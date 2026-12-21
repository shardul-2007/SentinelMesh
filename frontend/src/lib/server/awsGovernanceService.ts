import { DynamoDBClient, DescribeTableCommand } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { S3Client, HeadBucketCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { LambdaClient, GetFunctionConfigurationCommand } from '@aws-sdk/client-lambda';
import { CloudWatchClient, ListMetricsCommand } from '@aws-sdk/client-cloudwatch';

export type AwsServiceState = 'CONNECTED' | 'DEGRADED' | 'NOT_CONFIGURED' | 'ERROR';

export interface AwsServiceCheck {
  service: string;
  status: AwsServiceState;
  resource?: string;
  detail: string;
  latency_ms?: number;
}

export interface AwsInfrastructureStatus {
  overall_status: AwsServiceState;
  configured: boolean;
  region: string;
  checked_at: string;
  services: {
    api_gateway: AwsServiceCheck;
    lambda: AwsServiceCheck;
    dynamodb: AwsServiceCheck;
    s3: AwsServiceCheck;
    cloudwatch: AwsServiceCheck;
  };
}

export interface AwsPersistenceOutcome {
  aws_configured: boolean;
  s3_status: 'PERSISTED' | 'FAILED' | 'NOT_CONFIGURED';
  dynamodb_status: 'PERSISTED' | 'FAILED' | 'NOT_CONFIGURED';
  s3_bucket?: string;
  s3_key?: string;
  dynamodb_table?: string;
  error?: string;
}

function hasAwsCredentials(): boolean {
  return Boolean(
    process.env.AWS_ACCESS_KEY_ID &&
      process.env.AWS_SECRET_ACCESS_KEY
  );
}

function getAwsRegion(): string {
  return process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || 'us-east-1';
}

export class AwsGovernanceService {
  /**
   * Probes actual AWS services using AWS SDK v3 and live HTTP health check.
   * Never fabricates a CONNECTED status when credentials or resources are missing.
   */
  public async getInfrastructureStatus(): Promise<AwsInfrastructureStatus> {
    const region = getAwsRegion();
    const credsPresent = hasAwsCredentials();
    const apiGwUrl = (process.env.SENTINEL_API_GATEWAY_URL || '').replace(/\/+$/, '');
    const lambdaName = process.env.SENTINEL_LAMBDA_FUNCTION || '';
    const tableName = process.env.SENTINEL_DYNAMODB_TABLE || '';
    const bucketName = process.env.SENTINEL_S3_BUCKET || '';

    const checkedAt = new Date().toISOString();

    const services: AwsInfrastructureStatus['services'] = {
      api_gateway: {
        service: 'Amazon API Gateway',
        status: 'NOT_CONFIGURED',
        detail: 'Set SENTINEL_API_GATEWAY_URL to verify live HTTP API endpoint.',
      },
      lambda: {
        service: 'AWS Lambda (Policy Engine)',
        status: 'NOT_CONFIGURED',
        detail: 'Set AWS credentials and SENTINEL_LAMBDA_FUNCTION to verify serverless function.',
      },
      dynamodb: {
        service: 'Amazon DynamoDB (Audit Metadata)',
        status: 'NOT_CONFIGURED',
        detail: 'Set AWS credentials and SENTINEL_DYNAMODB_TABLE to verify audit table.',
      },
      s3: {
        service: 'Amazon S3 (Evidence Vault)',
        status: 'NOT_CONFIGURED',
        detail: 'Set AWS credentials and SENTINEL_S3_BUCKET to verify private evidence bucket.',
      },
      cloudwatch: {
        service: 'Amazon CloudWatch (Observability)',
        status: 'NOT_CONFIGURED',
        detail: 'Set AWS credentials to verify CloudWatch metrics namespace.',
      },
    };

    // 1. API Gateway HTTP Health Probe
    if (apiGwUrl) {
      const start = Date.now();
      try {
        const res = await fetch(`${apiGwUrl}/governance/health`, {
          method: 'GET',
          cache: 'no-store',
          signal: AbortSignal.timeout(4000),
        });
        const latency = Date.now() - start;
        if (res.ok) {
          services.api_gateway = {
            service: 'Amazon API Gateway',
            status: 'CONNECTED',
            resource: apiGwUrl,
            detail: `HTTP 200 OK from /governance/health (${latency}ms)`,
            latency_ms: latency,
          };
        } else {
          services.api_gateway = {
            service: 'Amazon API Gateway',
            status: 'DEGRADED',
            resource: apiGwUrl,
            detail: `Endpoint responded with HTTP ${res.status}`,
            latency_ms: latency,
          };
        }
      } catch (err: any) {
        services.api_gateway = {
          service: 'Amazon API Gateway',
          status: 'ERROR',
          resource: apiGwUrl,
          detail: err?.message || 'Failed to reach API Gateway URL',
        };
      }
    }

    if (!credsPresent) {
      const anyConfigured = Boolean(apiGwUrl || lambdaName || tableName || bucketName);
      return {
        overall_status: services.api_gateway.status === 'ERROR' ? 'ERROR' : 'NOT_CONFIGURED',
        configured: anyConfigured,
        region,
        checked_at: checkedAt,
        services,
      };
    }

    // 2. AWS Lambda Probe
    if (lambdaName) {
      const start = Date.now();
      try {
        const lambda = new LambdaClient({ region });
        const fn = await lambda.send(new GetFunctionConfigurationCommand({ FunctionName: lambdaName }));
        services.lambda = {
          service: 'AWS Lambda (Policy Engine)',
          status: fn.State === 'Active' ? 'CONNECTED' : 'DEGRADED',
          resource: lambdaName,
          detail: `Runtime ${fn.Runtime} (${fn.State || 'Active'})`,
          latency_ms: Date.now() - start,
        };
      } catch (err: any) {
        services.lambda = {
          service: 'AWS Lambda (Policy Engine)',
          status: 'ERROR',
          resource: lambdaName,
          detail: err?.message || 'Lambda inspection failed',
        };
      }
    }

    // 3. Amazon DynamoDB Probe
    if (tableName) {
      const start = Date.now();
      try {
        const ddb = new DynamoDBClient({ region });
        const tbl = await ddb.send(new DescribeTableCommand({ TableName: tableName }));
        services.dynamodb = {
          service: 'Amazon DynamoDB (Audit Metadata)',
          status: tbl.Table?.TableStatus === 'ACTIVE' ? 'CONNECTED' : 'DEGRADED',
          resource: tableName,
          detail: `Table ${tbl.Table?.TableStatus || 'UNKNOWN'} (${tbl.Table?.ItemCount ?? 0} items)`,
          latency_ms: Date.now() - start,
        };
      } catch (err: any) {
        services.dynamodb = {
          service: 'Amazon DynamoDB (Audit Metadata)',
          status: 'ERROR',
          resource: tableName,
          detail: err?.message || 'DynamoDB DescribeTable failed',
        };
      }
    }

    // 4. Amazon S3 Probe
    if (bucketName) {
      const start = Date.now();
      try {
        const s3 = new S3Client({ region });
        await s3.send(new HeadBucketCommand({ Bucket: bucketName }));
        services.s3 = {
          service: 'Amazon S3 (Evidence Vault)',
          status: 'CONNECTED',
          resource: bucketName,
          detail: 'Private bucket reachable via HeadBucket',
          latency_ms: Date.now() - start,
        };
      } catch (err: any) {
        services.s3 = {
          service: 'Amazon S3 (Evidence Vault)',
          status: 'ERROR',
          resource: bucketName,
          detail: err?.message || 'S3 HeadBucket failed',
        };
      }
    }

    // 5. Amazon CloudWatch Probe
    {
      const start = Date.now();
      try {
        const cw = new CloudWatchClient({ region });
        const metricsRes = await cw.send(
          new ListMetricsCommand({ Namespace: 'SentinelMesh/Governance' })
        );
        const count = metricsRes.Metrics?.length ?? 0;
        services.cloudwatch = {
          service: 'Amazon CloudWatch (Observability)',
          status: 'CONNECTED',
          resource: 'SentinelMesh/Governance',
          detail: `${count} custom governance metric(s) registered`,
          latency_ms: Date.now() - start,
        };
      } catch (err: any) {
        services.cloudwatch = {
          service: 'Amazon CloudWatch (Observability)',
          status: 'ERROR',
          resource: 'SentinelMesh/Governance',
          detail: err?.message || 'CloudWatch ListMetrics failed',
        };
      }
    }

    const statuses = Object.values(services).map((s) => s.status);
    let overall: AwsServiceState = 'CONNECTED';
    if (statuses.some((s) => s === 'ERROR')) {
      overall = 'ERROR';
    } else if (statuses.some((s) => s === 'DEGRADED') || statuses.some((s) => s === 'NOT_CONFIGURED')) {
      overall = statuses.some((s) => s === 'CONNECTED') ? 'DEGRADED' : 'NOT_CONFIGURED';
    }

    return {
      overall_status: overall,
      configured: true,
      region,
      checked_at: checkedAt,
      services,
    };
  }

  /**
   * Persists canonical RFC 8785 evidence to S3 and audit metadata to DynamoDB
   * when AWS credentials and resource names are configured.
   */
  public async persistEvidence(params: {
    event_id: string;
    timestamp: string;
    agent_id: string;
    action_type: string;
    resource: string;
    policy_decision: string;
    policy_id: string;
    policy_version: string;
    derived_risk_level: string;
    execution_status: string;
    approval_status: string;
    reason: string;
    evidence_hash: string;
    canonical_json: string;
  }): Promise<AwsPersistenceOutcome> {
    const region = getAwsRegion();
    const tableName = process.env.SENTINEL_DYNAMODB_TABLE || '';
    const bucketName = process.env.SENTINEL_S3_BUCKET || '';

    if (!hasAwsCredentials() || (!tableName && !bucketName)) {
      return {
        aws_configured: false,
        s3_status: 'NOT_CONFIGURED',
        dynamodb_status: 'NOT_CONFIGURED',
      };
    }

    const s3Key = `evidence/${params.event_id}.json`;
    let s3Status: 'PERSISTED' | 'FAILED' | 'NOT_CONFIGURED' = bucketName ? 'FAILED' : 'NOT_CONFIGURED';
    let ddbStatus: 'PERSISTED' | 'FAILED' | 'NOT_CONFIGURED' = tableName ? 'FAILED' : 'NOT_CONFIGURED';
    const errors: string[] = [];

    if (bucketName) {
      try {
        const s3 = new S3Client({ region });
        await s3.send(
          new PutObjectCommand({
            Bucket: bucketName,
            Key: s3Key,
            Body: params.canonical_json,
            ContentType: 'application/json',
            ServerSideEncryption: 'AES256',
            Metadata: {
              'sentinel-event-id': params.event_id,
              'sentinel-sha256': params.evidence_hash,
            },
          })
        );
        s3Status = 'PERSISTED';
      } catch (err: any) {
        s3Status = 'FAILED';
        errors.push(`S3: ${err?.message || 'PutObject failed'}`);
      }
    }

    if (tableName) {
      try {
        const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region }), {
          marshallOptions: { removeUndefinedValues: true },
        });
        await ddb.send(
          new PutCommand({
            TableName: tableName,
            Item: {
              event_id: params.event_id,
              agent_id: params.agent_id,
              action_type: params.action_type,
              resource: params.resource,
              policy_decision: params.policy_decision,
              policy_id: params.policy_id,
              policy_version: params.policy_version,
              derived_risk_level: params.derived_risk_level,
              execution_status: params.execution_status,
              approval_status: params.approval_status,
              reason: params.reason,
              timestamp: params.timestamp,
              evidence_hash: params.evidence_hash,
              s3_bucket: bucketName || null,
              s3_key: bucketName ? s3Key : null,
              s3_storage_status: s3Status,
            },
            ConditionExpression: 'attribute_not_exists(event_id)',
          })
        );
        ddbStatus = 'PERSISTED';
      } catch (err: any) {
        ddbStatus = 'FAILED';
        errors.push(`DynamoDB: ${err?.message || 'PutItem failed'}`);
      }
    }

    return {
      aws_configured: true,
      s3_status: s3Status,
      dynamodb_status: ddbStatus,
      s3_bucket: bucketName || undefined,
      s3_key: bucketName ? s3Key : undefined,
      dynamodb_table: tableName || undefined,
      error: errors.length > 0 ? errors.join('; ') : undefined,
    };
  }
}

export const awsGovernanceService = new AwsGovernanceService();
