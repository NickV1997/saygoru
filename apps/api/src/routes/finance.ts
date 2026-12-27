import { ORPCError } from "@orpc/server";
import { FinanceError, plaidFinance } from "@saygoru/adapters";
import type { Actor } from "@saygoru/contracts";
import type { RouterContext } from "./context.js";

export function financeRoutes({ authed, deps }: RouterContext) {
  const api = authed.finance;
  async function withFinance<T>(
    actor: Actor,
    action: (client: ReturnType<typeof plaidFinance>) => Promise<T>,
  ) {
    try {
      return await action(plaidFinance({ prisma: deps.prisma, secretStore: deps.secrets }, actor));
    } catch (error) {
      if (error instanceof FinanceError)
        throw new ORPCError("BAD_REQUEST", { message: error.message });
      throw error;
    }
  }
  return {
    finance: {
      status: api.status.handler(({ context }) => withFinance(context.actor, (c) => c.status())),
      configure: api.configure.handler(({ context, input }) =>
        withFinance(context.actor, (c) => c.configure(input)),
      ),
      start: api.start.handler(({ context }) => withFinance(context.actor, (c) => c.start())),
      finish: api.finish.handler(({ context }) => withFinance(context.actor, (c) => c.finish())),
      reconnect: api.reconnect.handler(({ context, input }) =>
        withFinance(context.actor, (c) => c.reconnect(input.id)),
      ),
      check: api.check.handler(({ context }) => withFinance(context.actor, (c) => c.check())),
      accounts: api.accounts.handler(({ context, input }) =>
        withFinance(context.actor, (c) => c.accounts(input.id)),
      ),
      unlink: api.unlink.handler(({ context, input }) =>
        withFinance(context.actor, (c) => c.unlink(input.id)),
      ),
      forget: api.forget.handler(({ context }) => withFinance(context.actor, (c) => c.forget())),
      authorize: api.authorize.handler(({ context, input }) =>
        withFinance(context.actor, (c) => c.authorize(input.botId, input.role)),
      ),
    },
  };
}
