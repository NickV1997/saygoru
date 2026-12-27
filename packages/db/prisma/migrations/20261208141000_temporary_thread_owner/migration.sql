-- A temporary chat belongs to its agent through temporaryBotId, like a main chat through botId.
ALTER TABLE "threads" DROP CONSTRAINT "threads_owner_chk";
ALTER TABLE "threads" ADD CONSTRAINT "threads_owner_chk" CHECK (
  num_nonnulls("botId", "groupId", "externalConversationId", "temporaryBotId") = 1
);
