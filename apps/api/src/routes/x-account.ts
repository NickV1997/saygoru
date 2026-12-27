import { ORPCError } from "@orpc/server";
import { XAccountError, xAccount } from "@saygoru/adapters";
import type { RouterContext } from "./context.js";

export function xAccountRoutes({ authed, deps }: RouterContext) {
  const client = (actor: { spaceId: string; userId: string }) =>
    xAccount({ prisma: deps.prisma, secretStore: deps.secrets }, actor);
  async function handle<T>(action: Promise<T>) {
    try {
      return await action;
    } catch (error) {
      if (error instanceof XAccountError)
        throw new ORPCError("BAD_REQUEST", { message: error.message });
      throw error;
    }
  }
  return {
    xAccount: {
      status: authed.xAccount.status.handler(({ context }) => client(context.actor).status()),
      connect: authed.xAccount.connect.handler(({ context, input }) =>
        handle(client(context.actor).connect(input)),
      ),
      authorize: authed.xAccount.authorize.handler(({ context, input }) =>
        handle(client(context.actor).authorize(input)),
      ),
      finish: authed.xAccount.finish.handler(({ context, input }) =>
        handle(client(context.actor).finish(input.code, input.state)),
      ),
      disconnect: authed.xAccount.disconnect.handler(({ context }) =>
        client(context.actor).disconnect(),
      ),
    },
  };
}
