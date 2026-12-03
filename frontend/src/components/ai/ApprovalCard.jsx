'use client';
import React, { useState } from 'react';
import Button from '../ui/Button';
import Badge from '../ui/Badge';
import { ShieldAlert, CheckCircle2, XCircle, ExternalLink, Github } from 'lucide-react';

export default function ApprovalCard({ approval, onApprove, onReject, isSubmitting = false }) {
  const [title, setTitle] = useState(approval.title || '');
  const [description, setDescription] = useState(approval.description || '');
  const isPending = approval.status === 'PENDING';
  const labels = approval.payload?.labels || [];

  const handleApprove = () => {
    onApprove(approval.id, { title, description, labels });
  };

  return (
    <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center space-x-2">
          <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0" />
          <span className="text-xs font-bold text-amber-300 uppercase tracking-wider">
            Human Approval Required — Create GitHub Issue
          </span>
        </div>
        <Badge
          variant={
            approval.status === 'EXECUTED'
              ? 'DONE'
              : approval.status === 'REJECTED' || approval.status === 'FAILED'
                ? 'URGENT'
                : 'REVIEW'
          }
        >
          {approval.status}
        </Badge>
      </div>

      <div className="flex items-center space-x-2 text-xs text-gray-400">
        <Github className="w-3.5 h-3.5 text-purple-400" />
        <span>Target Repository:</span>
        <span className="font-mono text-white font-semibold">{approval.targetRepo}</span>
      </div>

      {isPending ? (
        <div className="space-y-2.5">
          <div>
            <label className="block text-[11px] font-medium text-gray-400 mb-1">Issue Title</label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-gray-900/90 text-white rounded-lg border border-gray-800 focus:border-purple-500 outline-none"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-gray-400 mb-1">
              Issue Description
            </label>
            <textarea
              rows={4}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-gray-900/90 text-white rounded-lg border border-gray-800 focus:border-purple-500 outline-none font-mono"
            />
          </div>
        </div>
      ) : (
        <div className="space-y-1.5 text-xs bg-gray-900/60 p-3 rounded-lg border border-white/5">
          <p className="font-semibold text-white">{approval.title}</p>
          <p className="text-gray-400 whitespace-pre-wrap line-clamp-4">{approval.description}</p>
        </div>
      )}

      {labels.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {labels.map((label) => (
            <span
              key={label}
              className="text-[10px] px-2 py-0.5 rounded bg-purple-500/10 text-purple-300 border border-purple-500/20 font-mono"
            >
              {label}
            </span>
          ))}
        </div>
      )}

      {approval.status === 'EXECUTED' && approval.result?.htmlUrl && (
        <a
          href={approval.result.htmlUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center space-x-1.5 text-xs text-emerald-400 hover:underline font-medium"
        >
          <CheckCircle2 className="w-3.5 h-3.5" />
          <span>View Created Issue #{approval.result.issueNumber} on GitHub</span>
          <ExternalLink className="w-3 h-3" />
        </a>
      )}

      {approval.status === 'FAILED' && approval.result?.error && (
        <p className="text-xs text-red-400">Execution error: {approval.result.error}</p>
      )}

      {isPending && (
        <div className="flex items-center justify-end space-x-2 pt-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={isSubmitting}
            onClick={() => onReject(approval.id)}
          >
            <XCircle className="w-3.5 h-3.5 mr-1 text-red-400" />
            Reject
          </Button>
          <Button
            type="button"
            size="sm"
            isLoading={isSubmitting}
            disabled={!title.trim() || !description.trim()}
            onClick={handleApprove}
          >
            <CheckCircle2 className="w-3.5 h-3.5 mr-1" />
            Approve &amp; Create Issue
          </Button>
        </div>
      )}
    </div>
  );
}
