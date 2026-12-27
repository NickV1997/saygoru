import { Trans, useLingui } from "@lingui/react/macro";
import type { Bot, CreateGroupInput, Group } from "@saygoru/contracts";
import {
  GROUP_MEMBER_MAX,
  GROUP_MEMBER_MIN,
  GROUP_NAME_MAX_LENGTH,
  ProjectFolderSchema,
} from "@saygoru/contracts";
import { BotAvatar, Button, Checkbox, Input } from "@saygoru/ui-web";
import { X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useSpaceRpc } from "../lib/space-rpc";
import { useHoldToSort } from "../lib/use-hold-to-sort";
import { errorText } from "../lib/user-error";
import { DeleteItemDialog } from "./shell/dialogs";

function validSelection(name: string, selected: readonly string[]) {
  return (
    Boolean(name.trim()) &&
    selected.length >= GROUP_MEMBER_MIN &&
    selected.length <= GROUP_MEMBER_MAX
  );
}

/** Same members in the same order: the first member answers messages that @mention nobody. */
function sameLineup(left: readonly string[], right: readonly string[]) {
  return left.length === right.length && left.every((id, index) => right[index] === id);
}

function MemberPicker({
  bots,
  selected,
  onChange,
  onOpenBot,
  initiallyExpanded = false,
  selectOnName = false,
  reorderable = false,
}: {
  bots: Bot[];
  selected: string[];
  onChange: (selected: string[]) => void;
  onOpenBot?: (botId: string) => void;
  initiallyExpanded?: boolean;
  selectOnName?: boolean;
  /** Members can be dragged into order; the first one replies when nobody is @mentioned. */
  reorderable?: boolean;
}) {
  const { t } = useLingui();
  const listId = useId();
  const [expanded, setExpanded] = useState(initiallyExpanded);
  const [query, setQuery] = useState("");
  // Every bot ever picked this session stays listed when collapsed, so an
  // unchecked member remains re-checkable until the form is saved.
  const [everPicked, setEverPicked] = useState<ReadonlySet<string>>(() => new Set(selected));
  const selectable = useMemo(() => bots.filter((bot) => !bot.archivedAt), [bots]);
  // The filter field only exists in the expanded view; never let a stale
  // query hide members when the list is collapsed.
  const needle = expanded ? query.trim().toLowerCase() : "";
  const sorting = reorderable && !expanded;
  const list = useRef<HTMLDivElement>(null);
  const { preview, draggingId } = useHoldToSort({
    container: list,
    ids: selected,
    enabled: sorting && selected.length > 1,
    onReorder: onChange,
  });
  const lineup = preview ?? selected;
  const visible = useMemo(() => {
    let base = expanded ? selectable : selectable.filter((bot) => everPicked.has(bot.id));
    if (sorting) {
      // Members in their lineup order, then any unticked this session.
      const byId = new Map(base.map((bot) => [bot.id, bot]));
      base = [
        ...lineup.flatMap((id) => byId.get(id) ?? []),
        ...base.filter((bot) => !lineup.includes(bot.id)),
      ];
    }
    if (!needle) return base;
    return base.filter((bot) => bot.name.toLowerCase().includes(needle));
  }, [expanded, selectable, everPicked, needle, sorting, lineup]);

  function toggle(botId: string) {
    if (selected.includes(botId)) {
      onChange(selected.filter((id) => id !== botId));
    } else if (selected.length < GROUP_MEMBER_MAX) {
      setEverPicked((current) => new Set(current).add(botId));
      onChange([...selected, botId]);
    }
  }

  return (
    <div className="mt-5 flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between">
        <span className="text-sm text-muted-foreground">
          <Trans>Members ({selected.length})</Trans>
        </span>
        <Button
          variant="text"
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={() => setExpanded((value) => !value)}
          className="font-normal"
        >
          {expanded ? <Trans>Show selected</Trans> : <Trans>Show all</Trans>}
        </Button>
      </div>
      {sorting && selected.length > 1 ? (
        <p className="mt-1 text-sm text-muted-foreground">
          <Trans>
            The first agent replies when you don't @mention anyone. Hold an agent and drag to change
            the order.
          </Trans>
        </p>
      ) : null}
      {expanded ? (
        <>
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t`Filter bots`}
            aria-label={t`Filter bots`}
            className="mt-2"
          />
          <p className="mt-2 text-sm text-muted-foreground">
            <Trans>
              Pick {GROUP_MEMBER_MIN}–{GROUP_MEMBER_MAX}
            </Trans>
          </p>
        </>
      ) : null}
      <div ref={list} id={listId} className="mt-2 min-h-0 flex-1 space-y-1 overflow-y-auto">
        {visible.map((bot) => {
          const checked = selected.includes(bot.id);
          const sortable = sorting && checked && selected.length > 1;
          const replies = sorting && checked && lineup[0] === bot.id;
          return (
            <div
              key={bot.id}
              data-sort-id={sortable ? bot.id : undefined}
              data-member-lead={replies ? "true" : undefined}
              className={`flex w-full items-center rounded-xl px-2.5 py-2.5 ${
                checked ? "bg-accent" : "hover:bg-accent"
              } ${sortable ? "cursor-grab touch-manipulation select-none [-webkit-touch-callout:none]" : ""} ${
                draggingId === bot.id ? "opacity-70 ring-2 ring-ring" : ""
              }`}
            >
              <button
                type="button"
                onClick={() => (selectOnName ? toggle(bot.id) : onOpenBot?.(bot.id))}
                className="flex min-w-0 flex-1 items-center gap-3 text-start"
              >
                <BotAvatar
                  avatarSet={bot.avatarSet}
                  color={bot.color}
                  identity={bot.id}
                  size={32}
                  status={bot.status}
                />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-[15px] text-foreground" dir="auto">
                    {bot.name}
                  </span>
                  {replies ? (
                    <span className="text-[12px] text-muted-foreground">
                      <Trans>Replies first</Trans>
                    </span>
                  ) : null}
                </span>
              </button>
              <Checkbox
                checked={checked}
                aria-label={
                  checked ? t`Remove ${bot.name} from the group` : t`Add ${bot.name} to the group`
                }
                onCheckedChange={() => toggle(bot.id)}
              />
            </div>
          );
        })}
        {visible.length === 0 ? (
          <p className="px-2.5 py-2.5 text-sm text-muted-foreground">
            {expanded ? <Trans>No bots match</Trans> : <Trans>No members yet</Trans>}
          </p>
        ) : null}
      </div>
    </div>
  );
}

function ProjectPath({ folder }: { folder: string }) {
  const rpc = useSpaceRpc();
  const [root, setRoot] = useState("shared/projects");
  useEffect(() => {
    if (folder.startsWith("/")) return;
    let active = true;
    rpc.groups
      .projectRoot()
      .then((value) => {
        if (active) setRoot(value);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [rpc, folder]);
  return (
    <p className="mt-2 break-all text-xs text-muted-foreground">
      Project folder on the host
      <br />
      <code>{folder.startsWith("/") ? folder : `${root}/${folder}`}</code>
    </p>
  );
}

export function CreateGroupForm({
  project = false,
  bots,
  onCancel,
  onCreate,
  onOpenBot,
}: {
  project?: boolean;
  bots: Bot[];
  onCancel: () => void;
  onCreate: (input: CreateGroupInput) => Promise<void>;
  onOpenBot?: (botId: string) => void;
}) {
  const { t } = useLingui();
  const nameId = useId();
  const [name, setName] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [folder, setFolder] = useState<string | null>(null);
  const rpc = useSpaceRpc();
  const [mode, setMode] = useState<"new" | "existing">("new");
  const [browsePath, setBrowsePath] = useState<string>();
  const [location, setLocation] =
    useState<Awaited<ReturnType<typeof rpc.groups.projectDirectories>>>();
  const [locationInput, setLocationInput] = useState("");
  const [browseError, setBrowseError] = useState("");
  const [browseVersion, setBrowseVersion] = useState(0);
  useEffect(() => {
    if (!project) return;
    let active = true;
    setLocation(undefined);
    setBrowseError("");
    rpc.groups
      .projectDirectories({ path: browsePath })
      .then((result) => {
        if (!active) return;
        setLocation(result);
        if (result) setLocationInput(result.path);
      })
      .catch((cause) => {
        if (active) setBrowseError(errorText(cause, "Cannot open this folder"));
      });
    return () => {
      active = false;
    };
  }, [project, rpc, browsePath, browseVersion]);
  const browse = (value: string) => {
    setBrowsePath(value);
    setBrowseVersion((v) => v + 1);
  };
  const leaf = name.trim();
  const legacyFolder = (
    folder ??
    name
      .trim()
      .replace(/[^A-Za-z0-9._ -]/g, "-")
      .replace(/^[^A-Za-z0-9]+/, "")
  ).trim();
  const projectFolder = location
    ? mode === "existing"
      ? location.path
      : `${location.path.replace(/\/$/, "")}/${leaf}`
    : legacyFolder;
  const effectiveName =
    name.trim() || (mode === "existing" ? (location?.path.split("/").pop() ?? "") : "");
  const valid =
    validSelection(effectiveName, selected) &&
    effectiveName.length <= GROUP_NAME_MAX_LENGTH &&
    (!project ||
      (location !== undefined &&
        ProjectFolderSchema.safeParse(projectFolder).success &&
        (!location ||
          (locationInput === location.path &&
            (mode === "existing" || (leaf && !leaf.includes("/")))))));

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create() {
    if (submitting || !valid) return;
    setSubmitting(true);
    setError(null);
    try {
      await onCreate({
        name: effectiveName,
        botIds: selected,
        ...(project ? { projectFolder, ...(location ? { projectFolderMode: mode } : {}) } : {}),
      });
    } catch (cause) {
      setError(errorText(cause, t`Could not create group`));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="mb-4 flex items-center justify-between">
        <span className="text-sm text-muted-foreground">
          {project ? <Trans>New project</Trans> : <Trans>New group</Trans>}
        </span>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t`Cancel new group`}
          onClick={onCancel}
          className="text-muted-foreground"
        >
          <X />
        </Button>
      </div>
      {error ? (
        <p role="alert" className="mb-3 text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <label htmlFor={nameId} className="block text-sm text-muted-foreground">
        <Trans>Name</Trans>
        <Input
          id={nameId}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={
            project && mode === "existing" && location
              ? location.path.split("/").pop() || t`Name this project`
              : project
                ? t`Name this project`
                : t`Name this group`
          }
          maxLength={GROUP_NAME_MAX_LENGTH}
          className="mt-2"
        />
      </label>
      {project && (
        <div className="my-3">
          {location === null ? (
            <>
              <label className="text-sm">
                Folder name
                <Input
                  value={folder ?? legacyFolder}
                  maxLength={100}
                  onChange={(event) => setFolder(event.target.value)}
                />
              </label>
              <ProjectPath folder={legacyFolder} />
            </>
          ) : (
            <div className="space-y-2">
              <label className="block text-sm">
                Project setup
                <select
                  className="mt-1 block w-full rounded border bg-background p-2"
                  value={mode}
                  onChange={(event) => setMode(event.target.value as "new" | "existing")}
                >
                  <option value="new">Create a new folder</option>
                  <option value="existing">Use an existing folder</option>
                </select>
              </label>
              <label className="block text-sm">
                {mode === "existing" ? "Project folder" : "Create inside"}
                <Input
                  value={locationInput}
                  placeholder="Absolute folder path on your computer"
                  onChange={(event) => setLocationInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && locationInput) browse(locationInput);
                  }}
                />
              </label>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!locationInput}
                  onClick={() => browse(locationInput)}
                >
                  Open path
                </Button>
                {location?.parent && (
                  <Button variant="outline" size="sm" onClick={() => browse(location.parent!)}>
                    Up one folder
                  </Button>
                )}
              </div>
              {browseError ? (
                <p role="alert" className="text-sm text-destructive">
                  {browseError}
                </p>
              ) : location ? (
                <fieldset
                  className="m-0 min-w-0 max-h-36 overflow-y-auto rounded border p-0"
                  aria-label="Folders"
                >
                  {location.directories.map((dir) => (
                    <button
                      type="button"
                      key={dir}
                      className="block w-full truncate px-3 py-1.5 text-left text-sm hover:bg-accent"
                      onClick={() => browse(`${location.path.replace(/\/$/, "")}/${dir}`)}
                    >
                      {dir}
                    </button>
                  ))}
                  {!location.directories.length && (
                    <p className="p-2 text-xs text-muted-foreground">No subfolders</p>
                  )}
                </fieldset>
              ) : (
                <p className="text-xs text-muted-foreground">Loading folders…</p>
              )}
              {location && (
                <p className="break-all text-xs text-muted-foreground">
                  {mode === "new" ? "New folder" : "Selected folder"} <code>{projectFolder}</code>
                </p>
              )}
            </div>
          )}
          <p className="mt-2 text-xs text-muted-foreground">
            Choose the Team Computer agents for this project.
          </p>
        </div>
      )}
      <MemberPicker
        bots={project ? bots.filter((b) => b.computerMode === "team") : bots}
        selected={selected}
        onChange={setSelected}
        onOpenBot={onOpenBot}
        initiallyExpanded
        selectOnName={project}
      />
      <Button className="mt-5 w-full" disabled={submitting || !valid} onClick={() => void create()}>
        {submitting ? (
          <Trans>Creating…</Trans>
        ) : project ? (
          <Trans>Create project</Trans>
        ) : (
          <Trans>Create group</Trans>
        )}
      </Button>
    </div>
  );
}

export function GroupSettings({
  group,
  bots,
  onSave,
  onRemove,
  onClose,
  onOpenBot,
  covered = false,
}: {
  group: Group;
  bots: Bot[];
  onSave: (input: { name?: string; botIds?: string[] }) => Promise<void>;
  onRemove: () => Promise<void>;
  onClose: () => void;
  onOpenBot?: (botId: string) => void;
  /** A full-screen overlay is on top, so Escape belongs to it. */
  covered?: boolean;
}) {
  const { t } = useLingui();
  const nameId = useId();
  const [name, setName] = useState(group.name);
  const [selected, setSelected] = useState(group.members.map((member) => member.botId));
  // The panel can open on a cached group. A refreshed one replaces whatever was not edited, so a
  // save does not send the cached name or members back as a change.
  const [shownGroup, setShownGroup] = useState(group);
  if (group !== shownGroup) {
    setShownGroup(group);
    if (name === shownGroup.name) setName(group.name);
    const shownMembers = shownGroup.members.map((member) => member.botId);
    // Keep an unsaved reorder when the group refreshes; take the new lineup otherwise.
    if (sameLineup(selected, shownMembers)) {
      setSelected(group.members.map((member) => member.botId));
    }
  }
  const [saving, setSaving] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Closing while a save is in flight would let its completion close the panel
  // again after a reopen. While the delete confirmation or an overlay is open,
  // Escape belongs to it.
  useEffect(() => {
    if (saving || confirmingDelete || covered) return;
    const onKey = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !event.isComposing &&
        event.keyCode !== 229
      ) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [saving, confirmingDelete, covered, onClose]);

  async function save() {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await onSave({
        name: name.trim() !== group.name ? name.trim() : undefined,
        // A new order alone is a change: the first member is the one that replies.
        botIds: sameLineup(
          selected,
          group.members.map((member) => member.botId),
        )
          ? undefined
          : selected,
      });
    } catch (cause) {
      setError(errorText(cause, t`Could not save group`));
      return;
    } finally {
      setSaving(false);
    }
    // A save that finishes after the user switched chats must not close
    // whatever panel is open there.
    if (mounted.current) onClose();
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="mb-4 flex items-center justify-between">
        <span className="text-sm text-muted-foreground">
          {group.projectFolder ? <Trans>Project settings</Trans> : <Trans>Group settings</Trans>}
        </span>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t`Close panel`}
          disabled={saving}
          onClick={onClose}
        >
          <X size={16} strokeWidth={1.8} />
        </Button>
      </div>
      {error ? (
        <p role="alert" className="mb-3 text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <label htmlFor={nameId} className="block text-sm text-muted-foreground">
        <Trans>Name</Trans>
        <Input
          id={nameId}
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={GROUP_NAME_MAX_LENGTH}
          className="mt-2"
        />
      </label>
      {group.projectFolder && <ProjectPath folder={group.projectFolder} />}
      <MemberPicker
        bots={group.projectFolder ? bots.filter((b) => b.computerMode === "team") : bots}
        selected={selected}
        onChange={setSelected}
        onOpenBot={onOpenBot}
        reorderable
      />
      <Button
        className="mt-5 w-full"
        disabled={saving || !validSelection(name, selected)}
        onClick={() => void save()}
      >
        {saving ? <Trans>Saving…</Trans> : <Trans>Save</Trans>}
      </Button>
      <Button
        variant="destructive"
        className="mt-4 w-full"
        disabled={saving}
        onClick={() => setConfirmingDelete(true)}
      >
        {group.projectFolder ? <Trans>Delete project chat</Trans> : <Trans>Delete group</Trans>}
      </Button>
      {confirmingDelete ? (
        <DeleteItemDialog
          item={group}
          noun="group"
          onCancel={() => setConfirmingDelete(false)}
          onConfirm={onRemove}
        />
      ) : null}
    </div>
  );
}
