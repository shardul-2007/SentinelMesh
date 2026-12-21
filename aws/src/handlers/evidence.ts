import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';
import { createDefaultDeps, getConfigFromEnv, verifyS3EvidenceHash, StorageDeps, PipelineConfig } from '../lib/evidencePipeline';

export async function handleEvidenceVerify(
  event: APIGatewayProxyEventV2,
  deps: StorageDeps = createDefaultDeps(),
  config: PipelineConfig = getConfigFromEnv()
): Promise<APIGatewayProxyResultV2> {
  try {
    const eventId = event.pathParameters?.eventId?.trim();
    if (!eventId) {
      return {
        statusCode: 400,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ error: 'Missing eventId path parameter.' }),
      };
    }

    const verification = await verifyS3EvidenceHash(eventId, deps, config);
    if (!verification) {
      return {
        statusCode: 404,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ error: `Evidence '${eventId}' not found.` }),
      };
    }

    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(verification),
    };
  } catch (err: any) {
    return {
      statusCode: 500,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'Failed to retrieve or verify S3 evidence.' }),
    };
  }
}

export const handler = async (event: APIGatewayProxyEventV2) => handleEvidenceVerify(event);
