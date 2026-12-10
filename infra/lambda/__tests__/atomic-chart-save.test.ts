import { afterEach, expect, it, vi } from "vitest";
import { ddb } from "../ddb";
import { putSongB } from "../songbook-repo";
import { identifier } from "../security";

const now = Date.now();
const original = {
  pk: "SONGBOOK#book", sk: "SONG#song", entity: "Song", id: "song", title: "title",
  score: { sections: [] }, updatedAt: now, savedAt: now, version: "old", lastVersionedAt: now,
};
const body = { title: "title", score: { sections: [] }, expectedVersion: "old", atomicCompare: true };
const aborted = Object.assign(new Error("condition failed"), { name: "TransactionCanceledException" });
afterEach(() => vi.restoreAllMocks());

it("checks membership and exact existing chart version in a single transaction", async () => {
  const send = vi.spyOn(ddb, "send").mockResolvedValueOnce({ Item: original } as never).mockResolvedValueOnce({} as never);
  const result = await putSongB("book", "song", "user", body);
  expect(result.version).not.toBe("old");
  expect(send.mock.calls[0][0].input).toMatchObject({ ConsistentRead: true });
  expect(send.mock.calls[1][0].input).toMatchObject({ TransactItems: [
    { ConditionCheck: { Key: { pk: "USER#user", sk: "MEMBER#book" }, ConditionExpression: "#role IN (:owner, :editor)" } },
    { Put: { Item: { pk: "SONGBOOK#book", sk: "SONG#song" }, ConditionExpression: "#version = :expected AND entity = :song", ExpressionAttributeValues: { ":expected": "old" } } },
  ] });
  expect(send).toHaveBeenCalledTimes(2);
});

it("never creates a missing chart or writes after a known stale version", async () => {
  const send = vi.spyOn(ddb, "send").mockResolvedValueOnce({} as never).mockResolvedValueOnce({ Item: { ...original, version: "newer" } } as never);
  await expect(putSongB("book", "song", "user", body)).rejects.toMatchObject({ statusCode: 404 });
  await expect(putSongB("book", "song", "user", body)).rejects.toMatchObject({ current: { version: "newer" } });
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls.every(([cmd]) => cmd.constructor.name === "GetCommand")).toBe(true);
});

it("detects role revocation just before commit, and returns no chart data", async () => {
  const send = vi.spyOn(ddb, "send").mockResolvedValueOnce({ Item: original } as never)
    .mockRejectedValueOnce(aborted).mockResolvedValueOnce({ Item: { role: "viewer" } } as never);
  await expect(putSongB("book", "song", "user", body)).rejects.toMatchObject({ statusCode: 403 });
  expect(send).toHaveBeenCalledTimes(3);
});

it("creates history and the new chart together, never as a stale side effect", async () => {
  const send = vi.spyOn(ddb, "send").mockResolvedValueOnce({ Item: { ...original, lastVersionedAt: 0 } } as never)
    .mockResolvedValueOnce({ Items: [] } as never).mockRejectedValueOnce(aborted)
    .mockResolvedValueOnce({ Item: { role: "editor" } } as never).mockResolvedValueOnce({ Item: { ...original, version: "new" } } as never);
  await expect(putSongB("book", "song", "user", body)).rejects.toMatchObject({ current: { version: "new" } });
  expect(send.mock.calls[2][0].input).toMatchObject({
    TransactItems: [{ ConditionCheck: {} }, { Put: { Item: { entity: "Song" } } }, { Put: { Item: { entity: "Version", kind: "daily" } } }],
  });
  expect(send.mock.calls.filter(([cmd]) => cmd.constructor.name === "PutCommand")).toHaveLength(0);
});

it("makes the action address invalid to older handlers instead of falling through to upsert", () => {
  expect(() => identifier("song!apply-ai-draft-v1")).toThrow("Invalid identifier");
});
