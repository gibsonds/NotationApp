import {beforeEach,expect,it,vi} from "vitest";
const mock=vi.hoisted(()=>({ddb:vi.fn(),head:vi.fn(),events:vi.fn()}));
vi.mock("../ddb",()=>({TABLE:"existing",ddb:{send:mock.ddb}}));
vi.mock("../rehearsal-backup",async original=>({
  ...await original<typeof import("../rehearsal-backup")>(),
  rehearsalBackup:mock.head,verifiedActivitySize:mock.events,
}));
import {listRehearsalReceipts,saveRehearsalReceipt} from "../rehearsal-receipts";

const id="12345678-1234-1234-1234-123456789abc";
const request={reportReceipt:true,bytes:14000,mimeType:"audio/mp4",startedAt:1,endedAt:2,rehearsalId:id};
beforeEach(()=>{mock.ddb.mockReset().mockResolvedValue({Items:[]});mock.head.mockReset().mockResolvedValue({saved:true});mock.events.mockReset().mockResolvedValue(123);});
it("writes no private receipt until both archive objects verify", async ()=>{
  mock.events.mockRejectedValueOnce(new Error("No activity"));
  await expect(saveRehearsalReceipt("alice",id,request)).rejects.toThrow("No activity");
  expect(mock.ddb).not.toHaveBeenCalled();
  await expect(saveRehearsalReceipt("alice",id,{...request,owner:"bob"})).rejects.toThrow("Unexpected");
  await expect(saveRehearsalReceipt("alice",id,request)).resolves.toEqual({ready:true});
  expect(mock.ddb.mock.calls[0][0].input.Item).toMatchObject({id,sk:id,eventsBytes:123,bytes:14000,rehearsalId:id});
  expect(mock.head).toHaveBeenLastCalledWith("alice",id,{kind:"audio",bytes:14000,mimeType:"audio/mp4",verifyOnly:true});
});
it("derives each catalog and cursor scope from the authenticated caller", async ()=>{
  await saveRehearsalReceipt("alice",id,request);
  await listRehearsalReceipts("bob",id);
  const written=mock.ddb.mock.calls[0][0].input.Item.pk;
  const scoped=mock.ddb.mock.calls[1][0].input;
  expect(scoped.ExpressionAttributeValues[":owner"]).not.toBe(written);
  expect(scoped.ExclusiveStartKey).toEqual({pk:scoped.ExpressionAttributeValues[":owner"],sk:id});
  await expect(listRehearsalReceipts("alice","outside-partition")).rejects.toThrow("Invalid report cursor");
});

it("accepts identical retries without overwriting a conflicting rehearsal receipt", async ()=>{
  await expect(saveRehearsalReceipt("alice",id,request)).resolves.toEqual({ready:true});
  const command=mock.ddb.mock.calls[0][0].input;
  expect(command.ConditionExpression).toContain("attribute_not_exists(#pk) OR");
  expect(command.ConditionExpression).toContain("#group = :group");
  expect(command.ExpressionAttributeValues[":group"]).toBe(id);
  expect(command.ExpressionAttributeValues[":v0"]).toBe(request.startedAt);
  mock.ddb.mockRejectedValueOnce(Object.assign(new Error("conditional write"),{name:"ConditionalCheckFailedException"}));
  await expect(saveRehearsalReceipt("alice",id,{...request,startedAt:2})).rejects.toThrow("already indexed");
  const {rehearsalId:_,...ungrouped}=request;
  await saveRehearsalReceipt("alice",id,ungrouped);
  expect(mock.ddb.mock.calls.at(-1)?.[0].input.ConditionExpression).toContain("attribute_not_exists(#group)");
});
