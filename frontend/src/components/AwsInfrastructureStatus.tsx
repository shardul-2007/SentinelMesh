'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  Cloud,
  RefreshCw,
  Server,
  Database,
  HardDrive,
  Activity,
  Globe,
  ArrowRight,
  AlertTriangle,
  CheckCircle2,
  Sliders,
} from 'lucide-react';

type AwsState = 'CONNECTED' | 'DEGRADED' | 'NOT_CONFIGURED' | 'ERROR';

interface ServiceCheck {
  service: string;
  status: AwsState;
  resource?: string;
  detail: string;
  latency_ms?: number;
}

interface AwsStatusResponse {
  overall_status: AwsState;
  configured: boolean;
  region: string;
  checked_at: string;
  services: {
    api_gateway: ServiceCheck;
    lambda: ServiceCheck;
    dynamodb: ServiceCheck;
    s3: ServiceCheck;
    cloudwatch: ServiceCheck;
  };
}

function getBadgeStyle(status: AwsState) {
  switch (status) {
    case 'CONNECTED':
      return 'bg-[#15803D]/10 text-[#15803D] border-[#15803D]/25';
    case 'DEGRADED':
      return 'bg-[#D97706]/10 text-[#D97706] border-[#D97706]/25';
    case 'ERROR':
      return 'bg-[#DC2626]/10 text-[#DC2626] border-[#DC2626]/25';
    case 'NOT_CONFIGURED':
    default:
      return 'bg-[#F1F5F9] text-[#64748B] border-[#E5E7EB]';
  }
}

function getDotColor(status: AwsState) {
  switch (status) {
    case 'CONNECTED':
      return 'bg-[#15803D]';
    case 'DEGRADED':
      return 'bg-[#D97706]';
    case 'ERROR':
      return 'bg-[#DC2626]';
    default:
      return 'bg-[#94A3B8]';
  }
}

export function AwsInfrastructureStatus({ compact = true }: { compact?: boolean }) {
  const [data, setData] = useState<AwsStatusResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const probeAws = async () => {
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/aws/status', { cache: 'no-store' });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const json = (await res.json()) as AwsStatusResponse;
      setData(json);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to probe AWS infrastructure endpoint.');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    probeAws();
  }, []);

  const serviceRows = data
    ? [
        { key: 'api_gateway', icon: Globe, item: data.services.api_gateway },
        { key: 'lambda', icon: Server, item: data.services.lambda },
        { key: 'dynamodb', icon: Database, item: data.services.dynamodb },
        { key: 's3', icon: HardDrive, item: data.services.s3 },
        { key: 'cloudwatch', icon: Activity, item: data.services.cloudwatch },
      ]
    : [];

  return (
    <div className="p-4 sm:p-5 rounded-2xl bg-[#FFFFFF] border border-[#E5E7EB] shadow-xs space-y-4 overflow-hidden">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-[#E5E7EB]">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-[#2563EB]/10 border border-[#2563EB]/20 flex items-center justify-center text-[#2563EB] flex-shrink-0">
            <Cloud className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-sm font-bold text-[#172B4D]">AWS Cloud Governance Infrastructure</h3>
              {data && (
                <span
                  className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-mono font-bold border ${getBadgeStyle(
                    data.overall_status
                  )}`}
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${getDotColor(data.overall_status)}`} />
                  {data.overall_status}
                </span>
              )}
            </div>
            <p className="text-[11px] text-[#64748B] truncate">
              API Gateway &bull; Lambda Policy Engine &bull; DynamoDB Audit Store &bull; S3 Evidence Vault &bull; CloudWatch
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-shrink-0">
          <button
            type="button"
            onClick={probeAws}
            disabled={isLoading}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#F8FAFC] hover:bg-[#F1F5F9] text-[11px] font-bold text-[#172B4D] border border-[#E5E7EB] hover:border-[#2563EB]/40 transition disabled:opacity-50 shadow-xs"
          >
            <RefreshCw className={`w-3 h-3 text-[#2563EB] ${isLoading ? 'animate-spin' : ''}`} />
            <span>{isLoading ? 'Probing...' : 'Probe AWS'}</span>
          </button>
          {compact && (
            <Link
              href="/aws-governance"
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-[#FFFFFF] text-[11px] font-bold transition shadow-xs"
            >
              <span>Cloud Console</span>
              <ArrowRight className="w-3 h-3" />
            </Link>
          )}
        </div>
      </div>

      {errorMsg ? (
        <div className="p-3 rounded-xl bg-[#DC2626]/10 border border-[#DC2626]/20 text-xs text-[#DC2626] flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 flex-shrink-0" />
          <span>{errorMsg}</span>
        </div>
      ) : isLoading && !data ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="p-3.5 rounded-xl bg-[#F8FAFC] border border-[#E5E7EB] animate-pulse h-24" />
          ))}
        </div>
      ) : data ? (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
            {serviceRows.map(({ key, icon: Icon, item }) => (
              <div
                key={key}
                className="p-3.5 rounded-xl bg-[#F8FAFC] border border-[#E5E7EB] flex flex-col justify-between space-y-2"
              >
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <Icon className="w-3.5 h-3.5 text-[#2563EB] flex-shrink-0" />
                    <span className="font-bold text-[#172B4D] text-[11px] truncate">{item.service}</span>
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono font-bold border ${getBadgeStyle(
                      item.status
                    )}`}
                  >
                    <span className={`w-1.5 h-1.5 rounded-full ${getDotColor(item.status)}`} />
                    {item.status}
                  </span>
                  {typeof item.latency_ms === 'number' && (
                    <span className="text-[10px] font-mono text-[#64748B]">{item.latency_ms}ms</span>
                  )}
                </div>
                <p className="text-[10px] text-[#64748B] line-clamp-2 leading-snug" title={item.detail}>
                  {item.detail}
                </p>
              </div>
            ))}
          </div>

          {!data.configured && (
            <div className="p-3 rounded-xl bg-[#F8FAFC] border border-[#E5E7EB] flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px] text-[#64748B]">
              <div className="flex items-start sm:items-center gap-2">
                <Sliders className="w-3.5 h-3.5 text-[#2563EB] flex-shrink-0 mt-0.5 sm:mt-0" />
                <span>
                  <strong className="text-[#172B4D]">AWS Credentials Not Configured on Vercel:</strong> Core local policy evaluation, RFC 8785 SHA-256 hashing, and MST Testnet verification remain fully operational. Deploy <code className="font-mono text-[#2563EB]">aws/template.yaml</code> via AWS SAM and set server-side env vars to enable live S3/DynamoDB/Lambda persistence.
                </span>
              </div>
              <span className="font-mono text-[10px] text-[#64748B] flex-shrink-0">
                Region: {data.region}
              </span>
            </div>
          )}

          {data.overall_status === 'CONNECTED' && (
            <div className="p-2.5 rounded-xl bg-[#15803D]/10 border border-[#15803D]/20 text-[11px] text-[#15803D] flex items-center gap-2 font-medium">
              <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
              <span>All configured AWS governance resources verified live at {new Date(data.checked_at).toLocaleTimeString()}.</span>
            </div>
          )}
        </>
      ) : null}
    </div>
  );
}
