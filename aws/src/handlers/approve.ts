import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';
import { GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { Logger } from '@aws-lambda-powertools/logger';
import { createDefaultDeps, getConfigFromEnv, StorageDeps, PipelineConfig } from '../lib/evidencePipeline';

const logger = new Logger({ serviceName: 'sentinelmesh-governance' });

function jsonResponse(statusCode: number, body: unknown): APIGatewayProxyResultV2 {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}

export async function handleApprove(
  event: APIGatewayProxyEventV2,
  deps: StorageDeps = createDefaultDeps(),
  config: PipelineConfig = getConfigFromEnv(),
  expectedAdminKey: string = process.env.ADMIN_API_KEY || ''
): Promise<APIGatewayProxyResultV2> {
  try {
    // Enforce administrative authorization (never allow unauthenticated approval)
    const providedKey =
      event.headers?.['x-admin-key'] ||
      event.headers?.['X-Admin-Key'] ||
      '';
    if (!expectedAdminKey || providedKey !== expectedAdminKey) {
      logger.warn('Unauthorized approval attempt rejected');
      return jsonResponse(403, { error: 'Forbidden: Valid X-Admin-Key header required for governance approvals.' });
    }

    if (!event.body) {
      return jsonResponse(400, { error: 'Request body is required.' });
    }
    let body: any;
    try {
      body = JSON.parse(event.body);
    } catch {
      return jsonResponse(400, { error: 'Malformed JSON body.' });
    }

    const eventId = typeof body.event_id === 'string' ? body.event_id.trim() : '';
    const decision = body.decision === 'REJECTED' ? 'REJECTED' : body.decision === 'APPROVED' ? 'APPROVED' : '';
    const approverId = typeof body.approver_id === 'string' ? body.approver_id.trim() : 'chief-security-officer';
    const note = typeof body.note === 'string' ? body.note.trim() : '';

    if (!eventId || !decision) {
      return jsonResponse(400, { error: 'Both "event_id" and "decision" (APPROVED | REJECTED) are required.' });
    }

    const existing = await deps.ddbDoc.send(
      new GetCommand({
        TableName: config.tableName,
        Key: { event_id: eventId },
      })
    );

    if (!existing?.Item) {
      return jsonResponse(404, { error: `Governance event '${eventId}' not found.` });
    }
    if (existing.Item.policy_decision !== 'REQUIRE_APPROVAL') {
      return jsonResponse(400, { error: `Event '${eventId}' does not require approval.` });
    }
    if (existing.Item.approval_status !== 'PENDING') {
      return jsonResponse(409, { error: `Event '${eventId}' has already been decided (${existing.Item.approval_status}).` });
    }

    const decidedAt = new Date().toISOString();
    const executionStatus = decision === 'APPROVED' ? 'APPROVED_SIMULATED' : 'REJECTED';

    await deps.ddbDoc.send(
      new UpdateCommand({
        TableName: config.tableName,
        Key: { event_id: eventId },
        UpdateExpression:
          'SET approval_status = :appStatus, execution_status = :execStatus, approver_id = :approver, approval_note = :note, decided_at = :decidedAt',
        ConditionExpression: 'approval_status = :pending',
        ExpressionAttributeValues: {
          ':appStatus': decision,
          ':execStatus': executionStatus,
          ':approver': approverId,
          ':note': note || null,
          ':decidedAt': decidedAt,
          ':pending': 'PENDING',
        },
      })
    );

    logger.info('Approval decision recorded', { event_id: eventId, decision, approver_id: approverId });

    return jsonResponse(200, {
      event_id: eventId,
      decision,
      approval_status: decision,
      execution_status: executionStatus,
      approver_id: approverId,
      decided_at: decidedAt,
    });
  } catch (err: any) {
    logger.error('Approval error', { error: err?.message });
    return jsonResponse(500, { error: 'Failed to process governance approval.' });
  }
}

export const handler = async (event: APIGatewayProxyEventV2) => handleApprove(event);
