const { StateGraph, Annotation, START, END } = require('@langchain/langgraph');
const geminiClient = require('../embeddings/geminiClient');
const { retrieveRelevantChunks } = require('../retrieval/retriever');
const { getGeminiToolDeclarations, executeTool } = require('../tools');
const { DEVPULSE_SYSTEM_PROMPT, buildRepositoryContextPrompt } = require('../prompts/systemPrompts');
const aiRepo = require('../../repositories/ai.repository');
const config = require('../../config/env');
const logger = require('../../utils/logger');

const AgentState = Annotation.Root({
  userMessage: Annotation({ reducer: (_prev, next) => next }),
  history: Annotation({ reducer: (_prev, next) => next, default: () => [] }),
  repository: Annotation({ reducer: (_prev, next) => next, default: () => null }),
  context: Annotation({ reducer: (_prev, next) => next }),
  retrievedChunks: Annotation({ reducer: (_prev, next) => next, default: () => [] }),
  sources: Annotation({
    reducer: (prev, next) => {
      const merged = [...(prev || [])];
      for (const s of next || []) {
        const key = `${s.filePath}:${s.startLine || ''}-${s.endLine || ''}`;
        if (!merged.some((m) => `${m.filePath}:${m.startLine || ''}-${m.endLine || ''}` === key)) {
          merged.push(s);
        }
      }
      return merged;
    },
    default: () => [],
  }),
  conversationTurns: Annotation({ reducer: (_prev, next) => next, default: () => [] }),
  pendingFunctionCalls: Annotation({ reducer: (_prev, next) => next, default: () => [] }),
  toolExecutions: Annotation({
    reducer: (prev, next) => [...(prev || []), ...(next || [])],
    default: () => [],
  }),
  approvals: Annotation({
    reducer: (prev, next) => [...(prev || []), ...(next || [])],
    default: () => [],
  }),
  finalAnswer: Annotation({ reducer: (_prev, next) => next, default: () => '' }),
  stepCount: Annotation({ reducer: (_prev, next) => next, default: () => 0 }),
  indexStatus: Annotation({ reducer: (_prev, next) => next, default: () => null }),
});

const buildInitialTurns = (history, userMessage) => {
  const turns = [];
  for (const msg of history.slice(-10)) {
    if (msg.role === 'USER') {
      turns.push({ role: 'user', parts: [{ text: msg.content }] });
    } else if (msg.role === 'ASSISTANT') {
      turns.push({ role: 'model', parts: [{ text: msg.content }] });
    }
  }
  turns.push({ role: 'user', parts: [{ text: userMessage }] });
  return turns;
};

const buildAgentGraph = (onStatus = null) => {
  const notifyStatus = (status, detail = null) => {
    if (typeof onStatus === 'function') {
      onStatus({ status, detail, timestamp: new Date().toISOString() });
    }
  };

  // Node 1: Retrieve RAG context when a repository is selected and indexed
  const retrieveContextNode = async (state) => {
    if (!state.repository || !state.context.repositoryId) {
      notifyStatus('Analyzing request');
      return {
        conversationTurns: buildInitialTurns(state.history, state.userMessage),
      };
    }

    notifyStatus('Retrieving repository context', state.repository.fullName);
    try {
      const retrieval = await retrieveRelevantChunks({
        query: state.userMessage,
        workspaceId: state.context.workspaceId,
        repositoryId: state.context.repositoryId,
      });

      return {
        retrievedChunks: retrieval.chunks,
        sources: retrieval.sources,
        indexStatus: retrieval.indexStatus,
        conversationTurns: buildInitialTurns(state.history, state.userMessage),
      };
    } catch (err) {
      logger.warn('RAG retrieval skipped or failed during agent run', { error: err.message });
      return {
        retrievedChunks: [],
        indexStatus: 'UNAVAILABLE',
        conversationTurns: buildInitialTurns(state.history, state.userMessage),
      };
    }
  };

  // Node 2: Reasoning & Tool Selection via Gemini
  const callModelNode = async (state) => {
    notifyStatus('Analyzing code & reasoning');
    const repoContextText = buildRepositoryContextPrompt(state.repository, state.retrievedChunks);
    const systemInstruction = `${DEVPULSE_SYSTEM_PROMPT}\n\n${repoContextText}`;
    const tools = state.repository ? getGeminiToolDeclarations() : null;

    const response = await geminiClient.generateContent({
      contents: state.conversationTurns,
      systemInstruction,
      tools,
      temperature: 0.2,
    });

    const candidateContent = response?.candidates?.[0]?.content;
    const functionCalls = response?.functionCalls || [];

    const nextTurns = [...state.conversationTurns];
    if (candidateContent) {
      nextTurns.push(candidateContent);
    }

    return {
      conversationTurns: nextTurns,
      pendingFunctionCalls: functionCalls,
      finalAnswer: response?.text || state.finalAnswer || '',
      stepCount: state.stepCount + 1,
    };
  };

  // Node 3: Execute Authorized Tools & Observe Results
  const executeToolsNode = async (state) => {
    const calls = state.pendingFunctionCalls || [];
    const responseParts = [];
    const newExecutions = [];
    const newSources = [];
    const newApprovals = [];

    for (const fc of calls) {
      notifyStatus(`Executing tool: ${fc.name}`);
      const outcome = await executeTool(fc.name, fc.args || {}, state.context);

      newExecutions.push({
        toolName: fc.name,
        arguments: fc.args || {},
        success: outcome.success,
        durationMs: outcome.durationMs || 0,
        error: outcome.error || null,
      });

      if (outcome.success && outcome.result) {
        if (outcome.result.sourceReference) {
          newSources.push(outcome.result.sourceReference);
        }
        if (Array.isArray(outcome.result.sources)) {
          newSources.push(...outcome.result.sources);
        }
        if (outcome.result.pendingApproval && outcome.result.approval) {
          newApprovals.push(outcome.result.approval);
        }
      }

      responseParts.push({
        functionResponse: {
          name: fc.name,
          response: outcome.success
            ? { output: outcome.result }
            : { error: outcome.error },
        },
      });
    }

    const nextTurns = [
      ...state.conversationTurns,
      { role: 'user', parts: responseParts },
    ];

    return {
      conversationTurns: nextTurns,
      pendingFunctionCalls: [],
      toolExecutions: newExecutions,
      sources: newSources,
      approvals: newApprovals,
    };
  };

  // Node 4: Finalize
  const finalizeNode = async (state) => {
    const hasPendingApproval = (state.approvals || []).length > 0;
    notifyStatus(hasPendingApproval ? 'Waiting for approval' : 'Completed');
    return {
      finalAnswer:
        state.finalAnswer ||
        (hasPendingApproval
          ? 'I have prepared the GitHub issue proposal for your review. Please approve or reject it below.'
          : 'I could not generate a response for this request.'),
    };
  };

  const shouldContinue = (state) => {
    const hasCalls = (state.pendingFunctionCalls || []).length > 0;
    const withinLimit = state.stepCount < config.ai.maxAgentSteps;
    if (hasCalls && withinLimit) {
      return 'executeTools';
    }
    return 'finalize';
  };

  const graph = new StateGraph(AgentState)
    .addNode('retrieveContext', retrieveContextNode)
    .addNode('callModel', callModelNode)
    .addNode('executeTools', executeToolsNode)
    .addNode('finalize', finalizeNode)
    .addEdge(START, 'retrieveContext')
    .addEdge('retrieveContext', 'callModel')
    .addConditionalEdges('callModel', shouldContinue, {
      executeTools: 'executeTools',
      finalize: 'finalize',
    })
    .addEdge('executeTools', 'callModel')
    .addEdge('finalize', END);

  return graph.compile();
};

/**
 * Runs the LangGraph DevPulse AI agent for a conversation message.
 */
const runAgent = async ({
  userMessage,
  history = [],
  repository = null,
  workspaceId,
  conversationId,
  userId,
  onStatus = null,
}) => {
  const task = await aiRepo.createTask({
    conversationId,
    workspaceId,
    repositoryId: repository?.id || null,
    userId,
    intent: repository ? 'REPO_AGENT' : 'GENERAL_CHAT',
  });

  try {
    const compiledGraph = buildAgentGraph(onStatus);
    const finalState = await compiledGraph.invoke({
      userMessage,
      history,
      repository,
      context: {
        taskId: task.id,
        conversationId,
        workspaceId,
        repositoryId: repository?.id || null,
        userId,
      },
    });

    const hasPendingApproval = (finalState.approvals || []).length > 0;
    await aiRepo.updateTask(task.id, {
      status: hasPendingApproval ? 'WAITING_APPROVAL' : 'COMPLETED',
      stepsCount: finalState.stepCount || 1,
      completedAt: new Date(),
    });

    return {
      taskId: task.id,
      answer: finalState.finalAnswer,
      sources: finalState.sources || [],
      toolCalls: finalState.toolExecutions || [],
      approvals: finalState.approvals || [],
      indexStatus: finalState.indexStatus,
    };
  } catch (err) {
    await aiRepo.updateTask(task.id, {
      status: 'FAILED',
      errorMessage: err.message,
      completedAt: new Date(),
    });
    throw err;
  }
};

module.exports = {
  buildAgentGraph,
  runAgent,
};
