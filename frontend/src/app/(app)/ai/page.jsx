'use client';
import React, { useState, useEffect, useCallback, useRef, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { aiAPI, githubAPI } from '../../../lib/api';
import { useWorkspaceStore } from '../../../stores/workspaceStore';
import { useSocket } from '../../../lib/socket';
import Card from '../../../components/ui/Card';
import Button from '../../../components/ui/Button';
import Badge from '../../../components/ui/Badge';
import ApprovalCard from '../../../components/ai/ApprovalCard';
import {
  Bot,
  Send,
  Plus,
  Trash2,
  RefreshCw,
  FileCode2,
  Wrench,
  AlertTriangle,
  Database,
  Sparkles,
  ExternalLink,
  Loader2,
} from 'lucide-react';
import toast from 'react-hot-toast';

const STARTER_PROMPTS = [
  'Explain how authentication and authorization work in this repository.',
  'Show the latest 5 commits and summarize recent changes.',
  'Investigate potential bugs or security concerns in the codebase.',
  'List open GitHub issues in this repository.',
];

function AIAssistantContent() {
  const searchParams = useSearchParams();
  const initialRepoParam = searchParams.get('repositoryId');

  const currentWorkspace = useWorkspaceStore((s) => s.currentWorkspace);
  const socket = useSocket(currentWorkspace?.id, null);

  const [aiStatus, setAiStatus] = useState(null);
  const [repositories, setRepositories] = useState([]);
  const [selectedRepoId, setSelectedRepoId] = useState('');
  const [indexInfo, setIndexInfo] = useState(null);
  const [isIndexing, setIsIndexing] = useState(false);

  const [conversations, setConversations] = useState([]);
  const [activeConvId, setActiveConvId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [approvals, setApprovals] = useState([]);

  const [input, setInput] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [agentStatus, setAgentStatus] = useState(null);
  const [approvalBusyId, setApprovalBusyId] = useState(null);

  const messagesEndRef = useRef(null);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages, streamingText, approvals]);

  // Load AI service health
  useEffect(() => {
    aiAPI
      .getStatus()
      .then((res) => {
        if (res.data?.status) setAiStatus(res.data.status);
      })
      .catch(console.error);
  }, []);

  // Load workspace-connected repositories and conversations
  const loadWorkspaceData = useCallback(async () => {
    if (!currentWorkspace?.id) return;
    try {
      const [reposRes, convRes] = await Promise.all([
        githubAPI.getRepositories({ workspaceId: currentWorkspace.id }),
        aiAPI.listConversations(currentWorkspace.id),
      ]);
      const repoList = reposRes.data?.repositories || [];
      setRepositories(repoList);

      if (initialRepoParam && repoList.some((r) => r.id === initialRepoParam)) {
        setSelectedRepoId(initialRepoParam);
      } else if (!selectedRepoId && repoList.length > 0) {
        setSelectedRepoId(repoList[0].id);
      }

      const convList = convRes.data?.conversations || [];
      setConversations(convList);
      if (convList.length > 0 && !activeConvId) {
        setActiveConvId(convList[0].id);
      }
    } catch (err) {
      console.error('Failed to load AI workspace data:', err);
    }
  }, [currentWorkspace?.id, initialRepoParam, selectedRepoId, activeConvId]);

  useEffect(() => {
    loadWorkspaceData();
  }, [loadWorkspaceData]);

  // Load selected conversation messages & approvals
  const loadConversation = useCallback(async () => {
    if (!activeConvId || !currentWorkspace?.id) {
      setMessages([]);
      setApprovals([]);
      return;
    }
    try {
      const res = await aiAPI.getConversation(activeConvId, currentWorkspace.id);
      if (res.data) {
        setMessages(res.data.messages || []);
        setApprovals(res.data.approvals || []);
        if (res.data.conversation?.repositoryId) {
          setSelectedRepoId(res.data.conversation.repositoryId);
        }
      }
    } catch (err) {
      console.error('Failed to load conversation:', err);
    }
  }, [activeConvId, currentWorkspace?.id]);

  useEffect(() => {
    loadConversation();
  }, [loadConversation]);

  // Load selected repository index status
  const loadIndexStatus = useCallback(async () => {
    if (!selectedRepoId || !currentWorkspace?.id) {
      setIndexInfo(null);
      return;
    }
    try {
      const res = await aiAPI.getIndexStatus(selectedRepoId, currentWorkspace.id);
      if (res.data?.index) {
        setIndexInfo(res.data.index);
        setIsIndexing(
          res.data.index.status === 'INDEXING' || res.data.index.status === 'PENDING'
        );
      }
    } catch (err) {
      console.error('Failed to load index status:', err);
    }
  }, [selectedRepoId, currentWorkspace?.id]);

  useEffect(() => {
    loadIndexStatus();
  }, [loadIndexStatus]);

  // Real-time Socket.IO events for indexing, agent status, and approvals
  useEffect(() => {
    if (!socket) return;

    const handleIndexStatus = (data) => {
      if (data.repositoryId === selectedRepoId) {
        setIndexInfo((prev) => ({ ...(prev || {}), ...data }));
        setIsIndexing(data.status === 'INDEXING' || data.status === 'PENDING');
        if (data.status === 'READY') {
          toast.success(`Repository indexed (${data.fileCount} files, ${data.chunkCount} chunks)`);
        } else if (data.status === 'FAILED') {
          toast.error(`Indexing failed: ${data.errorMessage || 'Unknown error'}`);
        }
      }
    };

    const handleAgentStatus = (data) => {
      if (data.conversationId === activeConvId) {
        setAgentStatus(data);
      }
    };

    const handleApprovalEvent = (approval) => {
      if (approval.conversationId === activeConvId) {
        setApprovals((prev) => {
          const exists = prev.some((a) => a.id === approval.id);
          return exists ? prev.map((a) => (a.id === approval.id ? approval : a)) : [approval, ...prev];
        });
      }
    };

    socket.on('ai:index_status', handleIndexStatus);
    socket.on('ai:status', handleAgentStatus);
    socket.on('ai:approval_requested', handleApprovalEvent);
    socket.on('ai:approval_updated', handleApprovalEvent);

    return () => {
      socket.off('ai:index_status', handleIndexStatus);
      socket.off('ai:status', handleAgentStatus);
      socket.off('ai:approval_requested', handleApprovalEvent);
      socket.off('ai:approval_updated', handleApprovalEvent);
    };
  }, [socket, selectedRepoId, activeConvId]);

  const handleNewConversation = async () => {
    if (!currentWorkspace?.id) {
      toast.error('Please select a workspace first');
      return;
    }
    try {
      const res = await aiAPI.createConversation({
        workspaceId: currentWorkspace.id,
        repositoryId: selectedRepoId || null,
      });
      if (res.data?.conversation) {
        setConversations((prev) => [res.data.conversation, ...prev]);
        setActiveConvId(res.data.conversation.id);
        setMessages([]);
        setApprovals([]);
      }
    } catch (err) {
      toast.error(err.message || 'Failed to create conversation');
    }
  };

  const handleDeleteConversation = async (convId, e) => {
    e.stopPropagation();
    if (!currentWorkspace?.id) return;
    try {
      await aiAPI.deleteConversation(convId, currentWorkspace.id);
      setConversations((prev) => prev.filter((c) => c.id !== convId));
      if (activeConvId === convId) {
        setActiveConvId(null);
        setMessages([]);
        setApprovals([]);
      }
      toast.success('Conversation deleted');
    } catch (err) {
      toast.error(err.message || 'Failed to delete conversation');
    }
  };

  const handleRepoChange = async (repoId) => {
    setSelectedRepoId(repoId);
    if (activeConvId && currentWorkspace?.id) {
      try {
        await aiAPI.updateConversation(activeConvId, {
          workspaceId: currentWorkspace.id,
          repositoryId: repoId || null,
        });
      } catch (err) {
        console.error(err);
      }
    }
  };

  const handleTriggerIndex = async () => {
    if (!selectedRepoId || !currentWorkspace?.id) {
      toast.error('Select a connected repository first');
      return;
    }
    setIsIndexing(true);
    try {
      const res = await aiAPI.indexRepository(selectedRepoId, currentWorkspace.id);
      if (res.data?.index) {
        setIndexInfo(res.data.index);
      }
      toast.success('Repository indexing queued');
    } catch (err) {
      setIsIndexing(false);
      toast.error(err.message || 'Failed to queue repository index');
    }
  };

  const handleSendMessage = async (promptOverride = null) => {
    const textToSend = (promptOverride ?? input).trim();
    if (!textToSend || isSending || !currentWorkspace?.id) return;

    let targetConvId = activeConvId;
    if (!targetConvId) {
      try {
        const res = await aiAPI.createConversation({
          workspaceId: currentWorkspace.id,
          repositoryId: selectedRepoId || null,
        });
        if (res.data?.conversation) {
          targetConvId = res.data.conversation.id;
          setConversations((prev) => [res.data.conversation, ...prev]);
          setActiveConvId(targetConvId);
        }
      } catch (err) {
        toast.error(err.message || 'Failed to start conversation');
        return;
      }
    }

    const optimisticUserMsg = {
      id: `temp-${Date.now()}`,
      role: 'USER',
      content: textToSend,
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimisticUserMsg]);
    if (!promptOverride) setInput('');
    setIsSending(true);
    setStreamingText('');
    setAgentStatus({ status: 'Understanding request' });

    try {
      await aiAPI.streamMessage(
        targetConvId,
        {
          workspaceId: currentWorkspace.id,
          message: textToSend,
        },
        {
          onStatus: (s) => setAgentStatus(s),
          onDelta: (d) => setStreamingText((prev) => prev + (d.text || '')),
          onDone: (result) => {
            setStreamingText('');
            setAgentStatus(null);
            setMessages((prev) => [
              ...prev.filter((m) => m.id !== optimisticUserMsg.id),
              result.userMessage,
              result.assistantMessage,
            ]);
            if (result.approvals?.length > 0) {
              setApprovals((prev) => {
                const next = [...prev];
                for (const app of result.approvals) {
                  if (!next.some((a) => a.id === app.id)) next.unshift(app);
                }
                return next;
              });
            }
            loadWorkspaceData();
          },
          onError: (errData) => {
            setStreamingText('');
            setAgentStatus({ status: 'Failed', detail: errData.message });
            toast.error(errData.message || 'AI request failed');
          },
        }
      );
    } catch (err) {
      setStreamingText('');
      setAgentStatus(null);
      toast.error(err.message || 'Failed to communicate with DevPulse AI');
    } finally {
      setIsSending(false);
    }
  };

  const handleApprove = async (approvalId, editedData) => {
    if (!currentWorkspace?.id) return;
    setApprovalBusyId(approvalId);
    try {
      const res = await aiAPI.approveAction(approvalId, {
        workspaceId: currentWorkspace.id,
        ...editedData,
      });
      if (res.data?.approval) {
        setApprovals((prev) =>
          prev.map((a) => (a.id === approvalId ? res.data.approval : a))
        );
        toast.success('GitHub issue created successfully!');
        loadConversation();
      }
    } catch (err) {
      toast.error(err.message || 'Failed to approve and create GitHub issue');
    } finally {
      setApprovalBusyId(null);
    }
  };

  const handleReject = async (approvalId) => {
    if (!currentWorkspace?.id) return;
    setApprovalBusyId(approvalId);
    try {
      const res = await aiAPI.rejectAction(approvalId, currentWorkspace.id);
      if (res.data?.approval) {
        setApprovals((prev) =>
          prev.map((a) => (a.id === approvalId ? res.data.approval : a))
        );
        toast.success('Proposal rejected');
        loadConversation();
      }
    } catch (err) {
      toast.error(err.message || 'Failed to reject proposal');
    } finally {
      setApprovalBusyId(null);
    }
  };

  const selectedRepo = repositories.find((r) => r.id === selectedRepoId) || null;

  return (
    <div className="max-w-7xl mx-auto space-y-5">
      {/* Header + Service Health */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white tracking-tight flex items-center space-x-2">
            <Bot className="w-6 h-6 text-purple-400" />
            <span>DevPulse AI Engineering Assistant</span>
          </h1>
          <p className="text-xs text-gray-400 mt-1">
            Repository-grounded RAG assistant &amp; LangGraph software engineering agent with human-in-the-loop GitHub approvals
          </p>
        </div>

        {aiStatus && (
          <div className="flex items-center flex-wrap gap-2 text-xs">
            <span
              className={`px-2.5 py-1 rounded-lg border font-medium ${
                aiStatus.geminiConfigured
                  ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                  : 'bg-red-500/10 text-red-400 border-red-500/20'
              }`}
            >
              Gemini: {aiStatus.geminiConfigured ? aiStatus.geminiModel : 'API Key Missing'}
            </span>
            <span
              className={`px-2.5 py-1 rounded-lg border font-medium flex items-center space-x-1 ${
                aiStatus.vectorDb?.ok
                  ? 'bg-cyan-500/10 text-cyan-400 border-cyan-500/20'
                  : 'bg-amber-500/10 text-amber-400 border-amber-500/20'
              }`}
            >
              <Database className="w-3 h-3" />
              <span>ChromaDB: {aiStatus.vectorDb?.ok ? 'Connected' : 'Unavailable'}</span>
            </span>
          </div>
        )}
      </div>

      {aiStatus && (!aiStatus.geminiConfigured || !aiStatus.vectorDb?.ok) && (
        <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200 flex items-start space-x-2.5">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <div>
            {!aiStatus.geminiConfigured && (
              <p>
                <strong>Gemini API not configured:</strong> Set <code>GEMINI_API_KEY</code> in your environment to enable AI chat, embeddings, and agent tools.
              </p>
            )}
            {!aiStatus.vectorDb?.ok && (
              <p>
                <strong>ChromaDB unavailable:</strong> Start ChromaDB (e.g. via <code>docker-compose up -d chromadb</code>) to enable repository indexing and semantic RAG search.
              </p>
            )}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-6 items-start">
        {/* Conversation Sidebar */}
        <Card className="lg:col-span-1 space-y-4 p-4">
          <Button className="w-full" size="sm" onClick={handleNewConversation}>
            <Plus className="w-4 h-4 mr-1.5" />
            New Conversation
          </Button>

          <div className="space-y-1.5 max-h-[540px] overflow-y-auto pr-1">
            {conversations.length === 0 ? (
              <p className="text-xs text-gray-500 italic text-center py-6">
                No conversations yet
              </p>
            ) : (
              conversations.map((conv) => (
                <div
                  key={conv.id}
                  onClick={() => setActiveConvId(conv.id)}
                  className={`group flex items-center justify-between p-2.5 rounded-xl cursor-pointer transition text-xs border ${
                    activeConvId === conv.id
                      ? 'bg-purple-600/15 border-purple-500/30 text-white'
                      : 'bg-gray-900/40 border-white/5 text-gray-400 hover:text-white hover:bg-gray-900/80'
                  }`}
                >
                  <div className="truncate pr-2">
                    <p className="font-medium truncate">{conv.title}</p>
                    {conv.repository?.fullName && (
                      <p className="text-[10px] text-purple-400 font-mono truncate">
                        {conv.repository.fullName}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={(e) => handleDeleteConversation(conv.id, e)}
                    className="opacity-0 group-hover:opacity-100 p-1 text-gray-500 hover:text-red-400 transition"
                    title="Delete conversation"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>
        </Card>

        {/* Main Chat + Repository Context Panel */}
        <div className="lg:col-span-3 space-y-4">
          {/* Repository Selector & Indexing Bar */}
          <Card className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex-1 min-w-0">
              <label className="block text-[10px] font-semibold text-gray-400 uppercase tracking-wider mb-1">
                Connected Repository Context
              </label>
              <select
                value={selectedRepoId}
                onChange={(e) => handleRepoChange(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-gray-900 text-white rounded-lg border border-gray-800 focus:border-purple-500 outline-none"
              >
                <option value="">-- No repository selected (general mode) --</option>
                {repositories.map((repo) => (
                  <option key={repo.id} value={repo.id}>
                    {repo.fullName} {repo.project?.name ? `(${repo.project.name})` : ''}
                  </option>
                ))}
              </select>
            </div>

            {selectedRepoId && (
              <div className="flex items-center space-x-3 shrink-0 pt-2 sm:pt-4">
                <div className="text-right">
                  <Badge
                    variant={
                      indexInfo?.status === 'READY'
                        ? 'ACTIVE'
                        : indexInfo?.status === 'FAILED'
                          ? 'URGENT'
                          : 'IN_PROGRESS'
                    }
                  >
                    {indexInfo?.status || 'NOT_INDEXED'}
                  </Badge>
                  {indexInfo?.status === 'READY' && (
                    <p className="text-[10px] text-gray-400 mt-1 font-mono">
                      {indexInfo.fileCount} files • {indexInfo.chunkCount} chunks
                    </p>
                  )}
                </div>

                <Button
                  size="sm"
                  variant="secondary"
                  isLoading={isIndexing}
                  onClick={handleTriggerIndex}
                >
                  <RefreshCw className="w-3.5 h-3.5 mr-1.5" />
                  {indexInfo?.status === 'READY' ? 'Refresh Index' : 'Index Repo'}
                </Button>
              </div>
            )}
          </Card>

          {/* Messages & Streaming Output */}
          <Card className="p-5 flex flex-col min-h-[520px] max-h-[680px]">
            <div className="flex-1 overflow-y-auto space-y-4 pr-1">
              {messages.length === 0 && !streamingText ? (
                <div className="h-full flex flex-col items-center justify-center text-center py-10 space-y-5">
                  <div className="p-4 rounded-2xl bg-purple-500/10 border border-purple-500/20 text-purple-400">
                    <Sparkles className="w-8 h-8" />
                  </div>
                  <div className="max-w-md space-y-1.5">
                    <h3 className="text-base font-bold text-white">
                      Ask DevPulse AI about your repository
                    </h3>
                    <p className="text-xs text-gray-400">
                      {selectedRepo
                        ? `Selected: ${selectedRepo.fullName}. Index the repository for semantic RAG answers, or ask the agent to inspect commits, files, issues, and generate tests.`
                        : 'Connect a GitHub repository to a project first, then select it above to enable RAG code search and GitHub agent tools.'}
                    </p>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-w-xl w-full">
                    {STARTER_PROMPTS.map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        onClick={() => handleSendMessage(prompt)}
                        className="text-left p-3 rounded-xl bg-gray-900/70 hover:bg-gray-900 border border-white/5 hover:border-purple-500/30 text-xs text-gray-300 transition"
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <>
                  {messages.map((msg) => (
                    <div
                      key={msg.id}
                      className={`flex flex-col space-y-2 ${
                        msg.role === 'USER' ? 'items-end' : 'items-start'
                      }`}
                    >
                      <div
                        className={`max-w-[88%] rounded-2xl px-4 py-3 text-xs leading-relaxed ${
                          msg.role === 'USER'
                            ? 'bg-gradient-to-r from-purple-600/30 to-indigo-600/30 border border-purple-500/30 text-white'
                            : 'bg-gray-900/80 border border-white/10 text-gray-200'
                        }`}
                      >
                        <div className="whitespace-pre-wrap break-words">{msg.content}</div>

                        {/* Tool Executions */}
                        {msg.toolCalls && msg.toolCalls.length > 0 && (
                          <div className="mt-3 pt-2.5 border-t border-white/10 space-y-1.5">
                            <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-400 flex items-center space-x-1">
                              <Wrench className="w-3 h-3 text-purple-400" />
                              <span>Tools Executed</span>
                            </p>
                            <div className="flex flex-wrap gap-1.5">
                              {msg.toolCalls.map((tc, idx) => (
                                <span
                                  key={`${tc.toolName}-${idx}`}
                                  className={`text-[10px] px-2 py-0.5 rounded border font-mono ${
                                    tc.success
                                      ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/20'
                                      : 'bg-red-500/10 text-red-300 border-red-500/20'
                                  }`}
                                >
                                  {tc.toolName} ({tc.durationMs || 0}ms)
                                </span>
                              ))}
                            </div>
                          </div>
                        )}

                        {/* Source File References */}
                        {msg.sources && msg.sources.length > 0 && (
                          <div className="mt-3 pt-2.5 border-t border-white/10 space-y-1.5">
                            <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-400 flex items-center space-x-1">
                              <FileCode2 className="w-3 h-3 text-cyan-400" />
                              <span>Source References</span>
                            </p>
                            <div className="flex flex-wrap gap-1.5">
                              {msg.sources.map((src, idx) => {
                                const ghUrl =
                                  src.htmlUrl ||
                                  (selectedRepo
                                    ? `${selectedRepo.url}/blob/${src.branch || selectedRepo.defaultBranch || 'main'}/${src.filePath}${src.startLine ? `#L${src.startLine}-L${src.endLine || src.startLine}` : ''}`
                                    : null);
                                return ghUrl ? (
                                  <a
                                    key={`${src.filePath}-${idx}`}
                                    href={ghUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center space-x-1 text-[10px] px-2 py-0.5 rounded bg-cyan-500/10 text-cyan-300 border border-cyan-500/20 hover:bg-cyan-500/20 font-mono"
                                  >
                                    <span>
                                      {src.filePath}
                                      {src.startLine ? `:${src.startLine}-${src.endLine}` : ''}
                                    </span>
                                    <ExternalLink className="w-2.5 h-2.5" />
                                  </a>
                                ) : (
                                  <span
                                    key={`${src.filePath}-${idx}`}
                                    className="text-[10px] px-2 py-0.5 rounded bg-gray-800 text-gray-300 font-mono"
                                  >
                                    {src.filePath}
                                  </span>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  ))}

                  {/* Live Streaming Assistant Bubble */}
                  {streamingText && (
                    <div className="flex flex-col items-start">
                      <div className="max-w-[88%] rounded-2xl px-4 py-3 text-xs leading-relaxed bg-gray-900/80 border border-purple-500/30 text-gray-200 whitespace-pre-wrap">
                        {streamingText}
                      </div>
                    </div>
                  )}

                  {/* Human-in-the-loop Approval Cards */}
                  {approvals.map((approval) => (
                    <ApprovalCard
                      key={approval.id}
                      approval={approval}
                      onApprove={handleApprove}
                      onReject={handleReject}
                      isSubmitting={approvalBusyId === approval.id}
                    />
                  ))}
                </>
              )}
              <div ref={messagesEndRef} />
            </div>

            {/* Real-time Agent Execution Status */}
            {agentStatus && (
              <div className="mt-3 px-3 py-1.5 rounded-lg bg-purple-500/10 border border-purple-500/20 text-[11px] text-purple-300 flex items-center space-x-2">
                {isSending && <Loader2 className="w-3.5 h-3.5 animate-spin text-purple-400" />}
                <span>
                  {agentStatus.status}
                  {agentStatus.detail ? ` — ${agentStatus.detail}` : ''}
                </span>
              </div>
            )}

            {/* Chat Input */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleSendMessage();
              }}
              className="mt-4 pt-3 border-t border-white/5 flex items-center space-x-3"
            >
              <input
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder={
                  selectedRepo
                    ? `Ask about ${selectedRepo.fullName}, request tests, or propose a GitHub issue...`
                    : 'Ask DevPulse AI...'
                }
                disabled={isSending}
                className="flex-1 px-4 py-2.5 text-xs bg-gray-900/90 text-white rounded-xl border border-gray-800 focus:border-purple-500 outline-none placeholder-gray-500"
              />
              <Button type="submit" isLoading={isSending} disabled={!input.trim()}>
                <Send className="w-4 h-4 mr-1.5" />
                Send
              </Button>
            </form>
          </Card>
        </div>
      </div>
    </div>
  );
}

export default function AIAssistantPage() {
  return (
    <Suspense
      fallback={
        <div className="flex items-center justify-center h-64">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-purple-500" />
        </div>
      }
    >
      <AIAssistantContent />
    </Suspense>
  );
}
