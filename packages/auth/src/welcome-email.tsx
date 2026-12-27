/** @jsxRuntime automatic */
import type { TransactionalEmail } from "@saygoru/adapter-kit";
import { displayName } from "@saygoru/core";
import { Text } from "react-email";
import { message } from "./email.js";

export function welcomeEmail(
  user: { email: string; name: string },
  unsubscribeUrl: string,
): Promise<TransactionalEmail> {
  return message(
    user.email,
    "Welcome to Saygoru Agent",
    <>
      <Text>Hi {displayName(user.name, "there")},</Text>
      <Text>Thanks for signing up for Saygoru Agent.</Text>
    </>,
    unsubscribeUrl,
  );
}
