import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';
import { Logger } from '@aws-lambda-powertools/logger';
import { Metrics, MetricUnit } from '@aws-lambda-powertools/metrics';
import { createDefaultDeps, getConfigFromEnv, runVerifiableEvidencePipeline, StorageDeps, PipelineConfig } from '../lib/evidencePipeline';

const logger = new Logger({ serviceName: 'sentinelmesh-governance' });
const metrics = new Metrics({ namespace: 'SentinelMesh/Governance', serviceName: 'sentinelmesh-governance' });

function jsonResponse(statusCode: number, body: unknown): APIGatewayProxyResultV2 {
  return {
    statusCode,
    headers: {
      'Content-Type': 'application/json',
      'X-Content-Type-Options': 'nosniff',
    },
    body: JSON.stringify(body),
  };
}

export async function handleEvaluate(
  event: APIGatewayProxyEventV2,
  deps: StorageDeps = createDefaultDeps(),
  config: PipelineConfig = getConfigFromEnv()
): Promise<APIGatewayProxyResultV2> {
  const startMs = Date.now();
  try {
    if (!event.body) {
      return jsonResponse(400, { error: 'Request body is required.' });
    }
    let parsedBody: unknown;
    try {
      parsedBody = JSON.parse(event.body);
    } catch {
      return jsonResponse(400, { error: 'Malformed JSON in request body.' });
    }

    const result = await runVerifiableEvidencePipeline(parsedBody, deps, config);
    const latencyMs = Date.now() - startMs;

    metrics.addMetric('EvaluationsTotal', MetricUnit.Count, 1);
    metrics.addMetric('PolicyEvaluationLatencyMs', MetricUnit.Milliseconds, latencyMs);
    if (result.decision === 'ALLOW') metrics.addMetric('DecisionAllow', MetricUnit.Count, 1);
    if (result.decision === 'BLOCK') metrics.addMetric('DecisionBlock', MetricUnit.Count, 1);
    if (result.decision === 'REQUIRE_APPROVAL') metrics.addMetric('DecisionRequireApproval', MetricUnit.Count, 1);
    if (result.storage_status === 'FAILED') metrics.addMetric('StorageErrors', MetricUnit.Count, 1);
    metrics.publishStoredMetrics();

    logger.info('Evaluated AI agent action', {
      event_id: result.event_id,
      agent_id: result.agent_id,
      decision: result.decision,
      policy_id: result.policy_id,
      storage_status: result.storage_status,
      latency_ms: latencyMs,
    });

    if (result.storage_status === 'FAILED') {
      return jsonResponse(502, {
        ...result,
        error: result.storage_error || 'Evidence persistence failed.',
      });
    }

    return jsonResponse(200, result);
  } catch (err: any) {
    const msg = err?.message || 'Internal evaluation error';
    const isValidation =
      msg.includes('Invalid or missing') || msg.includes('Request payload must be');
    logger.error('Policy evaluation error', { error: msg });
    return jsonResponse(isValidation ? 400 : 500, {
      error: isValidation ? msg : 'Internal governance evaluation failure.',
    });
  }
}

export const handler = async (event: APIGatewayProxyEventV2) => handleEvaluate(event);
