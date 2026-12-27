import { Trans, useLingui } from "@lingui/react/macro";
import type { BotAvatarSet } from "@saygoru/contracts";
import {
  BOT_INSTRUCTIONS_MAX_LENGTH,
  BOT_NAME_MAX_LENGTH,
  DEFAULT_AGENT_PERSONALITY,
  DEFAULT_NEW_BOT_AVATAR_SET,
} from "@saygoru/contracts";
import {
  type ChatModelChoice,
  chatModelChoices,
  connectedModelChoices,
  newClientId,
  parseModelOptionKey,
} from "@saygoru/core";
import {
  BOT_AVATAR_COLORS,
  BotAvatar,
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
} from "@saygoru/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useSpaceQueries } from "../../lib/query";
import { errorText } from "../../lib/user-error";
import { BotLookPicker } from "./avatar-studio-popover";
import { ChatModelPicker } from "./chat-model-picker";

export interface CreateBotDialogInput {
  name: string;
  instructions?: string;
  initialMemory?: string;
  modelProvider?: string;
  modelId?: string;
  color: string;
  /** Reserve the logo preview's persistent seed through creation and retries. */
  id?: string;
  avatarSet: BotAvatarSet;
  /** The organic family the preview drew; omitted when a studio shape is picked. */
  avatarFamily?: number;
}

/** Mounted only while open; the parent unmounts it from `onCancel` or after `onCreate`. */
export function CreateBotDialog({
  onCancel,
  onCreate,
  modelOptions = [],
}: {
  modelOptions?: ChatModelChoice[];
  onCancel: () => void;
  onCreate: (input: CreateBotDialogInput) => Promise<void>;
}) {
  const { t } = useLingui();
  const nameRef = useRef<HTMLInputElement>(null);
  const [instructions, setInstructions] = useState(DEFAULT_AGENT_PERSONALITY);
  const [initialMemory, setInitialMemory] = useState("");
  const [modelKey, setModelKey] = useState("");
  const [name, setName] = useState("");
  const [previewId] = useState(() => `c${newClientId().replaceAll("-", "").slice(0, 24)}`);
  const [color, setColor] = useState(
    () => BOT_AVATAR_COLORS[Math.floor(Math.random() * BOT_AVATAR_COLORS.length)]!,
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trimmed = name.trim();

  async function create() {
    if (!trimmed || submitting) return;
    setError(null);
    setSubmitting(true);

    try {
      const model = parseModelOptionKey(modelKey);
      await onCreate({
        ...(initialMemory ? { initialMemory } : {}),
        ...(model ? { modelProvider: model.provider, modelId: model.modelId } : {}),
        name: trimmed,
        ...(instructions.trim() ? { instructions: instructions.trim() } : {}),
        color,
        avatarSet: DEFAULT_NEW_BOT_AVATAR_SET,
        id: previewId,
      });
    } catch (err) {
      setError(errorText(err, t`Could not create bot`));
      setSubmitting(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !submitting) onCancel();
      }}
    >
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        initialFocus={nameRef}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md"
        data-testid="create-bot-dialog"
      >
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            void create();
          }}
        >
          <DialogHeader>
            <DialogTitle className="text-center">
              <Trans>New bot</Trans>
            </DialogTitle>
          </DialogHeader>
          <div className="flex justify-center py-2">
            <BotAvatar color={color} identity={previewId} size={96} />
          </div>
          <Input
            ref={nameRef}
            aria-label={t`Name`}
            placeholder={t`Name your Bot`}
            value={name}
            maxLength={BOT_NAME_MAX_LENGTH}
            onChange={(event) => setName(event.target.value)}
            className="text-center"
          />
          <label className="grid gap-2 text-sm">
            <Trans>Personality and system prompt</Trans>
            <textarea
              className="rounded-lg border border-input bg-background p-3"
              rows={3}
              maxLength={BOT_INSTRUCTIONS_MAX_LENGTH}
              value={instructions}
              onChange={(event) => setInstructions(event.target.value)}
            />
          </label>
          <label className="grid gap-2 text-sm">
            <Trans>Starting memory (MEMORY.md)</Trans>
            <textarea
              className="rounded-lg border border-input bg-background p-3"
              rows={3}
              value={initialMemory}
              onChange={(e) => setInitialMemory(e.target.value)}
            />
          </label>
          {modelOptions.length > 0 && (
            <div>
              <label htmlFor="new-agent-model">
                <Trans>Model</Trans>
              </label>
              <ChatModelPicker
                id="new-agent-model"
                choices={modelOptions}
                value={modelKey}
                onChange={setModelKey}
              />
            </div>
          )}
          {error ? (
            <p role="alert" data-testid="create-bot-error" className="text-[13px] text-destructive">
              {error}
            </p>
          ) : null}
          <BotLookPicker value={color} onChange={setColor} />
          <DialogFooter>
            <Button type="button" variant="outline" disabled={submitting} onClick={onCancel}>
              <Trans>Cancel</Trans>
            </Button>
            <Button type="submit" disabled={!trimmed || submitting}>
              <Trans>Create</Trans>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ConnectedCreateBotDialog(
  props: Pick<Parameters<typeof CreateBotDialog>[0], "onCancel" | "onCreate">,
) {
  const queries = useSpaceQueries();
  const { t } = useLingui();
  const credentials = useQuery(queries.models.credentials.queryOptions());
  const models = useQuery(queries.models.list.queryOptions());
  const options = chatModelChoices(
    connectedModelChoices(credentials.data ?? [], models.data ?? []),
    "",
    t`Space default`,
  );
  return <CreateBotDialog {...props} modelOptions={options} />;
}
