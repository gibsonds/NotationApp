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
