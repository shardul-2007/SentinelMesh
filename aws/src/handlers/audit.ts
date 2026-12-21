import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';
import { QueryCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { createDefaultDeps, getConfigFromEnv, StorageDeps, PipelineConfig } from '../lib/evidencePipeline';

function jsonResponse(statusCode: number, body: unknown): APIGatewayProxyResultV2 {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}

export async function handleAudit(
  event: APIGatewayProxyEventV2,
  deps: StorageDeps = createDefaultDeps(),
  config: PipelineConfig = getConfigFromEnv()
): Promise<APIGatewayProxyResultV2> {
  try {
    const qs = event.queryStringParameters || {};
    const agentId = qs.agent_id?.trim();
    const decision = qs.decision?.trim().toUpperCase();
    const limit = Math.min(Math.max(parseInt(qs.limit || '50', 10) || 50, 1), 100);

    let items: any[] = [];
    if (agentId) {
      const res = await deps.ddbDoc.send(
        new QueryCommand({
          TableName: config.tableName,
          IndexName: 'AgentTimestampIndex',
          KeyConditionExpression: 'agent_id = :aid',
          ExpressionAttributeValues: { ':aid': agentId },
          ScanIndexForward: false,
          Limit: limit,
        })
      );
      items = res?.Items || [];
    } else if (decision && ['ALLOW', 'BLOCK', 'REQUIRE_APPROVAL'].includes(decision)) {
      const res = await deps.ddbDoc.send(
        new QueryCommand({
          TableName: config.tableName,
          IndexName: 'DecisionTimestampIndex',
          KeyConditionExpression: 'policy_decision = :dec',
          ExpressionAttributeValues: { ':dec': decision },
          ScanIndexForward: false,
          Limit: limit,
        })
      );
      items = res?.Items || [];
    } else {
      const res = await deps.ddbDoc.send(
        new ScanCommand({
          TableName: config.tableName,
          Limit: limit,
        })
      );
      items = (res?.Items || []).sort((a: any, b: any) =>
        String(b.timestamp || '').localeCompare(String(a.timestamp || ''))
      );
    }

    return jsonResponse(200, {
      total: items.length,
      events: items,
    });
  } catch (err: any) {
    return jsonResponse(500, { error: 'Failed to query audit metadata from DynamoDB.' });
  }
}

export const handler = async (event: APIGatewayProxyEventV2) => handleAudit(event);
