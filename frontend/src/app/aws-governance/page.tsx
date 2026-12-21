'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  Cloud,
  ShieldCheck,
  Server,
  Database,
  HardDrive,
  Activity,
  Lock,
  Boxes,
  Play,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  ArrowRight,
  ExternalLink,
  RefreshCw,
} from 'lucide-react';
import { Header } from '@/components/Header';
import { AwsInfrastructureStatus } from '@/components/AwsInfrastructureStatus';
import { StatusBadge } from '@/components/StatusBadge';
import { api } from '@/lib/api';
import { AuditEventSummary } from '@/lib/types';

export default function AwsGovernancePage() {
  const [recentEvents, setRecentEvents] = useState<AuditEventSummary[]>([]);
  const [loadingEvents, setLoadingEvents] = useState(true);
  const [runningScenario, setRunningScenario] = useState<string | null>(null);
  const [pipelineResult, setPipelineResult] = useState<any>(null);
  const [pipelineError, setPipelineError] = useState<string | null>(null);

  const loadEvents = async () => {
    setLoadingEvents(true);
    try {
      const res = await api.getEvents({ page: 1, page_size: 8 });
      setRecentEvents(Array.isArray(res?.events) ? res.events : []);
    } catch {
      setRecentEvents([]);
    } finally {
      setLoadingEvents(false);
    }
  };

  useEffect(() => {
    loadEvents();
  }, []);

  const runPipelineTest = async (preset: {
    key: string;
    agent_id: string;
    action_type: string;
    resource: string;
    reason: string;
  }) => {
    setRunningScenario(preset.key);
    setPipelineError(null);
    try {
      const res = await api.evaluateAction({
        agent_id: preset.agent_id,
        action_type: preset.action_type,
        resource: preset.resource,
        reason: preset.reason,
        client_risk_level: 'MEDIUM',
      });
      setPipelineResult(res);
      await loadEvents();
    } catch (err: any) {
      setPipelineError(err?.message || 'Pipeline evaluation failed.');
    } finally {
      setRunningScenario(null);
    }
  };

  const pipelineSteps = [
    { step: '01', title: 'AI Agent Intent', desc: 'Agent proposes tool/API action', icon: Server },
    { step: '02', title: 'API Gateway', desc: 'Validates payload & CORS/Auth', icon: Cloud },
    { step: '03', title: 'AWS Lambda', desc: 'Runs shared policyCore engine', icon: ShieldCheck },
    { step: '04', title: 'RFC 8785 + SHA-256', desc: 'Canonicalizes & hashes evidence', icon: Lock },
    { step: '05', title: 'Amazon S3 + DynamoDB', desc: 'Private vault + conditional audit', icon: Database },
    { step: '06', title: 'MST Blockchain', desc: 'Anchors digest on Testnet', icon: Boxes },
  ];

  return (
    <div className="flex flex-col min-h-full bg-[#F7F8FA] text-[#172B4D] font-sans selection:bg-[#2563EB]/20">
      <Header
        title="AWS Cloud Governance & Verifiable Evidence Pipeline"
        subtitle="Serverless policy execution (Lambda + API Gateway), S3 Evidence Vault, DynamoDB Audit Store & CloudWatch"
        onRefresh={loadEvents}
        isRefreshing={loadingEvents}
      />

      <div className="p-4 sm:p-6 lg:p-8 space-y-6 max-w-7xl mx-auto w-full">
        {/* Live AWS Infrastructure Status */}
        <AwsInfrastructureStatus compact={false} />

        {/* Verifiable Evidence Pipeline Architecture */}
        <section className="p-5 sm:p-6 rounded-2xl bg-[#FFFFFF] border border-[#E5E7EB] shadow-xs space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-[#E5E7EB]">
            <div>
              <h2 className="text-sm font-bold text-[#172B4D]">
                SentinelMesh Verifiable Evidence Pipeline
              </h2>
              <p className="text-xs text-[#64748B]">
                End-to-end zero-trust execution from AI agent request to AWS S3/DynamoDB persistence and MST Testnet anchoring
              </p>
            </div>
            <span className="text-[10px] font-mono px-2.5 py-1 rounded bg-[#2563EB]/10 text-[#2563EB] border border-[#2563EB]/20 font-bold w-fit">
              AWS SAM + SDK v3 + Powertools
            </span>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
            {pipelineSteps.map((s) => {
              const Icon = s.icon;
              return (
                <div
                  key={s.step}
                  className="p-3.5 rounded-xl bg-[#F8FAFC] border border-[#E5E7EB] flex flex-col justify-between space-y-2"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-mono font-bold text-[#2563EB]">STEP {s.step}</span>
                    <Icon className="w-4 h-4 text-[#2563EB]" />
                  </div>
                  <div>
                    <p className="text-xs font-bold text-[#172B4D]">{s.title}</p>
                    <p className="text-[10px] text-[#64748B] mt-0.5 leading-snug">{s.desc}</p>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* Interactive Pipeline Demonstration */}
        <section className="p-5 sm:p-6 rounded-2xl bg-[#FFFFFF] border border-[#E5E7EB] shadow-xs space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-[#E5E7EB]">
            <div>
              <h2 className="text-sm font-bold text-[#172B4D]">
                Test Verifiable Evidence Pipeline (Live Evaluation)
              </h2>
              <p className="text-xs text-[#64748B]">
                Dispatch a real AI-agent action to test policy evaluation, RFC 8785 SHA-256 hashing, and AWS persistence status
              </p>
            </div>
            <Link
              href="/simulator"
              className="text-xs font-bold text-[#2563EB] hover:underline flex items-center gap-1"
            >
              <span>Open Full Agent Gateway</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <button
              type="button"
              disabled={runningScenario !== null}
              onClick={() =>
                runPipelineTest({
                  key: 'allow',
                  agent_id: 'agent-data-analyzer',
                  action_type: 'READ',
                  resource: 'public/quarterly_security_metrics.pdf',
                  reason: 'Winter Hacks AWS pipeline verification (ALLOW)',
                })
              }
              className="p-4 rounded-xl bg-[#F8FAFC] hover:bg-[#F1F5F9] border border-[#E5E7EB] hover:border-[#15803D]/40 text-left transition space-y-1.5 disabled:opacity-50"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-[#172B4D]">1. Permitted Read</span>
                <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-[#15803D]/10 text-[#15803D] border border-[#15803D]/20">
                  ALLOW
                </span>
              </div>
              <p className="text-[11px] text-[#64748B] font-mono truncate">
                READ public/quarterly_security_metrics.pdf
              </p>
            </button>

            <button
              type="button"
              disabled={runningScenario !== null}
              onClick={() =>
                runPipelineTest({
                  key: 'block',
                  agent_id: 'agent-guest',
                  action_type: 'READ',
                  resource: 'restricted/production_vault_keys.env',
                  reason: 'Winter Hacks AWS pipeline verification (BLOCK)',
                })
              }
              className="p-4 rounded-xl bg-[#F8FAFC] hover:bg-[#F1F5F9] border border-[#E5E7EB] hover:border-[#DC2626]/40 text-left transition space-y-1.5 disabled:opacity-50"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-[#172B4D]">2. Secret Vault Access</span>
                <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-[#DC2626]/10 text-[#DC2626] border border-[#DC2626]/20">
                  BLOCK
                </span>
              </div>
              <p className="text-[11px] text-[#64748B] font-mono truncate">
                READ restricted/production_vault_keys.env
              </p>
            </button>

            <button
              type="button"
              disabled={runningScenario !== null}
              onClick={() =>
                runPipelineTest({
                  key: 'approval',
                  agent_id: 'agent-financial-bot',
                  action_type: 'DELETE',
                  resource: 'db://ledger/transactions_2025',
                  reason: 'Winter Hacks AWS pipeline verification (REQUIRE_APPROVAL)',
                })
              }
              className="p-4 rounded-xl bg-[#F8FAFC] hover:bg-[#F1F5F9] border border-[#E5E7EB] hover:border-[#D97706]/40 text-left transition space-y-1.5 disabled:opacity-50"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-[#172B4D]">3. Ledger Deletion</span>
                <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-[#D97706]/10 text-[#D97706] border border-[#D97706]/20">
                  REQUIRE_APPROVAL
                </span>
              </div>
              <p className="text-[11px] text-[#64748B] font-mono truncate">
                DELETE db://ledger/transactions_2025
              </p>
            </button>
          </div>

          {pipelineError && (
            <div className="p-3 rounded-xl bg-[#DC2626]/10 border border-[#DC2626]/20 text-xs text-[#DC2626]">
              {pipelineError}
            </div>
          )}

          {pipelineResult && (
            <div className="p-4 rounded-xl bg-[#F8FAFC] border border-[#E5E7EB] space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <StatusBadge type="decision" value={pipelineResult.decision} />
                  <span className="font-mono font-bold text-[#172B4D]">{pipelineResult.event_id}</span>
                  <span className="font-mono text-[#2563EB] font-semibold">{pipelineResult.policy_id}</span>
                </div>
                <span className="text-[11px] font-mono text-[#64748B]">
                  {new Date(pipelineResult.timestamp).toLocaleTimeString()}
                </span>
              </div>

              <p className="text-[#64748B]">{pipelineResult.reason}</p>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 font-mono text-[11px]">
                <div className="p-2.5 rounded-lg bg-[#FFFFFF] border border-[#E5E7EB]">
                  <span className="text-[10px] text-[#64748B] font-sans font-bold uppercase block">
                    RFC 8785 SHA-256 Digest
                  </span>
                  <span className="text-[#2563EB] font-bold break-all">{pipelineResult.integrity_hash}</span>
                </div>
                <div className="p-2.5 rounded-lg bg-[#FFFFFF] border border-[#E5E7EB]">
                  <span className="text-[10px] text-[#64748B] font-sans font-bold uppercase block">
                    Amazon S3 &amp; DynamoDB
                  </span>
                  <span className="text-[#172B4D] font-bold">
                    S3: {pipelineResult.aws_persistence?.s3_status || 'NOT_CONFIGURED'} | DDB:{' '}
                    {pipelineResult.aws_persistence?.dynamodb_status || 'NOT_CONFIGURED'}
                  </span>
                </div>
                <div className="p-2.5 rounded-lg bg-[#FFFFFF] border border-[#E5E7EB]">
                  <span className="text-[10px] text-[#64748B] font-sans font-bold uppercase block">
                    MST Blockchain Anchor
                  </span>
                  <Link href="/integrity" className="text-[#2563EB] font-bold hover:underline">
                    Verify in Evidence Center &rarr;
                  </Link>
                </div>
              </div>
            </div>
          )}
        </section>

        {/* Latest Governance Decisions Table */}
        <section className="rounded-2xl bg-[#FFFFFF] border border-[#E5E7EB] overflow-hidden shadow-xs">
          <div className="p-4 border-b border-[#E5E7EB] flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-[#172B4D]">Latest Governance Decisions &amp; Evidence Hashes</h3>
              <p className="text-xs text-[#64748B]">Recent zero-trust evaluations with RFC 8785 SHA-256 digests</p>
            </div>
            <Link href="/audit" className="text-xs font-bold text-[#2563EB] hover:underline">
              Full Audit Explorer &rarr;
            </Link>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs min-w-[680px]">
              <thead className="bg-[#F8FAFC] text-[#64748B] border-b border-[#E5E7EB]">
                <tr>
                  <th className="py-2.5 px-4 font-bold uppercase text-[10px]">Event ID</th>
                  <th className="py-2.5 px-4 font-bold uppercase text-[10px]">Agent</th>
                  <th className="py-2.5 px-4 font-bold uppercase text-[10px]">Action &amp; Resource</th>
                  <th className="py-2.5 px-4 font-bold uppercase text-[10px]">Decision</th>
                  <th className="py-2.5 px-4 font-bold uppercase text-[10px]">SHA-256 Evidence Hash</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5E7EB] font-mono">
                {recentEvents.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-[#64748B] font-sans">
                      {loadingEvents ? 'Loading governance events...' : 'No governance events recorded yet.'}
                    </td>
                  </tr>
                ) : (
                  recentEvents.map((ev) => (
                    <tr key={ev.id} className="hover:bg-[#F8FAFC] transition-colors">
                      <td className="py-3 px-4 font-bold text-[#2563EB]">{ev.id}</td>
                      <td className="py-3 px-4 text-[#172B4D] font-bold">{ev.agent_id}</td>
                      <td className="py-3 px-4 text-[#64748B] max-w-[240px] truncate">
                        <span className="font-bold text-[#172B4D] mr-1.5">{ev.action_type}</span>
                        {ev.resource}
                      </td>
                      <td className="py-3 px-4 font-sans">
                        <StatusBadge type="decision" value={ev.policy_decision} size="sm" />
                      </td>
                      <td className="py-3 px-4 text-[#64748B] text-[11px]">
                        {ev.integrity_hash ? `${ev.integrity_hash.slice(0, 14)}...${ev.integrity_hash.slice(-8)}` : '—'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}
