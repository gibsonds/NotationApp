import {createHash} from "node:crypto";
import {GetCommand,PutCommand,QueryCommand} from "@aws-sdk/lib-dynamodb";
import {ddb,TABLE} from "./ddb";
import {rehearsalBackup,validateBackup,verifiedActivitySize} from "./rehearsal-backup";
import {RequestError} from "./security";

const pkFor=(sub:string)=>"REHEARSAL_REPORTS#"+createHash("sha256").update(sub).digest("hex");
const groupPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export async function saveRehearsalReceipt(sub:string,id:string,body:Record<string,unknown>) {
  if(body.reportReceipt!==true||Object.keys(body).some(k=>!["reportReceipt","bytes","mimeType","startedAt","endedAt","rehearsalId"].includes(k)))
    throw new RequestError(400,"Unexpected report receipt field.");
  const {startedAt,endedAt,rehearsalId}=body;
  if(typeof startedAt!=="number"||typeof endedAt!=="number"||!Number.isSafeInteger(startedAt)||!Number.isSafeInteger(endedAt)||
    startedAt<=0||endedAt<startedAt||endedAt> Date.now()+24*60*60*1000||
    (rehearsalId!==undefined&&(typeof rehearsalId!=="string"||!groupPattern.test(rehearsalId))))
      throw new RequestError(400,"Invalid report details.");
  const audio={kind:"audio",bytes:body.bytes,mimeType:body.mimeType,verifyOnly:true};
  const spec=validateBackup(id,audio);
  const [,eventsBytes]=await Promise.all([rehearsalBackup(sub,id,audio),verifiedActivitySize(sub,id)]);
  const report={id:id.toLowerCase(),startedAt,endedAt,bytes:spec.bytes,mimeType:spec.mimeType,eventsBytes,
    ...(typeof rehearsalId==="string"?{rehearsalId:rehearsalId.toLowerCase()}:{})};
  // One idempotent row per authenticated owner and take. Never read another
  // partition, store presigned URLs, or enumerate objects in S3.
  // Retries must not move a verified take to a different rehearsal or
  // silently replace its original timestamps. The equality branch accepts
  // a repeated backup or a receipt restored from the same archived metadata.
  const fields=["startedAt","endedAt","bytes","mimeType","eventsBytes"] as const;
  const names:Record<string,string>={"#pk":"pk","#group":"rehearsalId"};
  const values:Record<string,string|number>={};
  const same=fields.map((field,i)=>{
    names["#f"+i]=field; values[":v"+i]=report[field];
    return "#f"+i+" = :v"+i;
  });
  if("rehearsalId" in report&&report.rehearsalId) {
    values[":group"]=report.rehearsalId; same.push("#group = :group");
  } else same.push("attribute_not_exists(#group)");
  try {
    await ddb.send(new PutCommand({TableName:TABLE,Item:{pk:pkFor(sub),sk:report.id,...report},
      ConditionExpression:"attribute_not_exists(#pk) OR ("+same.join(" AND ")+")",
      ExpressionAttributeNames:names,ExpressionAttributeValues:values}));
  } catch(error) {
    if((error as {name?:string})?.name==="ConditionalCheckFailedException")
      throw new RequestError(409,"This take is already indexed with different report details.");
    throw error;
  }
  return {ready:true};
}
export async function listRehearsalReceipts(sub:string, cursor?:string) {
  if(cursor&&!groupPattern.test(cursor))throw new RequestError(400,"Invalid report cursor.");
  const pk=pkFor(sub);
  const result=await ddb.send(new QueryCommand({TableName:TABLE,
    KeyConditionExpression:"pk = :owner",ExpressionAttributeValues:{":owner":pk},Limit:100,
    ...(cursor?{ExclusiveStartKey:{pk,sk:cursor.toLowerCase()}}:{})}));
  return {
    reports:(result.Items??[]).map(({id,startedAt,endedAt,bytes,mimeType,eventsBytes,rehearsalId})=>({
      id,startedAt,endedAt,bytes,mimeType,eventsBytes,...(rehearsalId?{rehearsalId}:{}),
    })),
    ...(result.LastEvaluatedKey?{cursor:result.LastEvaluatedKey.sk}:{}),
  };
}

export async function readOwnedRehearsalReceipt(sub:string,id:string){
  if(!groupPattern.test(id))throw new RequestError(400,"Invalid take identifier.");
  const result=await ddb.send(new GetCommand({TableName:TABLE,Key:{pk:pkFor(sub),sk:id.toLowerCase()},ConsistentRead:true}));
  if(!result.Item)throw new RequestError(404,"That take is not available in your private reports.");
  return result.Item;
}
