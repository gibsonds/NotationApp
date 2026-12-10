import { PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb, TABLE } from "./ddb";
import { DIAGNOSTIC_TTL_SECONDS, type DiagnosticBatch } from "./edit-diagnostics-schema";

const partition = (sub: string) => `EDITTRACE#${sub}`;
export async function storeEditDiagnostics(sub: string, batch: DiagnosticBatch) {
  const now = Math.floor(Date.now() / 1000);
  const day = new Date().toISOString().slice(0, 10);
  try {
    await ddb.send(new PutCommand({
      TableName: TABLE,
      Item: { pk: partition(sub), sk: `${day}#${batch.id}`, ttl: now + DIAGNOSTIC_TTL_SECONDS, day, batch },
      ConditionExpression: "attribute_not_exists(pk)",
    }));
  } catch (error) {
    if ((error as Error).name !== "ConditionalCheckFailedException") throw error;
  }
}

export async function listEditDiagnostics(sub: string) {
  const now = Math.floor(Date.now() / 1000);
  const cutoffDay = new Date((now - DIAGNOSTIC_TTL_SECONDS) * 1000).toISOString().slice(0, 10);
  const out = await ddb.send(new QueryCommand({
    TableName: TABLE, Limit: 100, ScanIndexForward: false,
    KeyConditionExpression: "pk = :pk AND sk >= :start",
    ExpressionAttributeValues: { ":pk": partition(sub), ":start": cutoffDay },
  }));
  return (out.Items ?? []).filter(i => i.ttl > now)
    .map(i => ({ day: i.day, counts: i.batch.counts, elapsedSeconds: i.batch.elapsedSeconds }));
}
