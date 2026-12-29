# Arc API keys

Create a key in Arc Settings and enter it in Connect apps → Arc for the intended agent.
New standalone Settings keys expire 365 days after issuance, not 365 days after connecting. Saygoru displays
Arc’s `expiresAt` and does not extend existing keys. To renew access, replace the key in
Arc and reconnect with the new key. Replacing the key invalidates the old one.

For agent pairing, approve and poll to redeem the request within 24 hours of creation.
Approval does not restart the clock. New paired access lasts until revoked or replaced;
disconnecting a paired agent revokes its grant. Disconnecting an imported Settings key
only unlinks that bot. Existing grants keep their original expiry.
