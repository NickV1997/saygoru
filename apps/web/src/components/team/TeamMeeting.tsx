import { useLingui } from "@lingui/react/macro";
import { BotAvatar, Button, type LogoAvatarCallPose } from "@saygoru/ui-web";
import { Mic, MicOff, PhoneOff, SkipForward } from "lucide-react";
import { Fragment, useEffect, useRef, useState } from "react";
import {
  endMeeting,
  type MeetingLine,
  type MeetingMember,
  meetingVoiceLevel,
  setMeetingMuted,
  skipSpeaking,
  useTeamMeeting,
} from "../../lib/team-meeting";
import "./team-meeting.css";

/** The meeting screen: everyone's creature in a tile, live captions, and the call controls. */
export function TeamMeeting() {
  const { t } = useLingui();
  const meeting = useTeamMeeting();
  const captions = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!meeting) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [meeting]);
  const lineCount = meeting?.lines.length ?? 0;
  const heard = meeting?.heard ?? "";
  useEffect(() => {
    const box = captions.current;
    if (box && (lineCount || heard)) box.scrollTop = box.scrollHeight;
  }, [lineCount, heard]);
  if (!meeting) return null;

  const names = new Map(meeting.members.map((member) => [member.id, member.name]));
  const elapsed = Math.max(0, Math.floor((now - meeting.startedAt) / 1000));
  const clock = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, "0")}`;
  const joining = meeting.awake.length < meeting.members.length;
  const status = joining
    ? t`Waking everyone up…`
    : meeting.muted
      ? t`You're muted`
      : meeting.speakingId
        ? t`${names.get(meeting.speakingId) ?? ""} is talking`
        : meeting.listening
          ? t`Listening — say "everyone" or someone's name`
          : meeting.thinkingIds.length
            ? t`Thinking…`
            : "";

  const pose = (member: MeetingMember): LogoAvatarCallPose => {
    if (meeting.speakingId === member.id) return "speaking";
    if (meeting.thinkingIds.includes(member.id)) return "thinking";
    if (meeting.heard && !meeting.muted) return "hearing";
    return "listening";
  };

  return (
    <div className="team-meeting" role="dialog" aria-modal="true" aria-label={t`Team meeting`}>
      <header className="team-meeting-header">
        <div>
          <h1>{t`Team meeting`}</h1>
          <p>
            <span className="team-meeting-live" aria-hidden />
            {clock} · {t`${meeting.members.length} agents`}
          </p>
        </div>
      </header>

      <section className="team-meeting-grid" data-count={Math.min(meeting.members.length, 6)}>
        {meeting.members.map((member, index) => {
          const awake = meeting.awake.includes(member.id);
          const talking = meeting.speakingId === member.id;
          const thinking = meeting.thinkingIds.includes(member.id);
          return (
            <div
              key={member.id}
              className="team-meeting-tile"
              data-talking={talking}
              data-awake={awake}
              style={{ "--tile-delay": `${index * 70}ms` } as React.CSSProperties}
            >
              <BotAvatar
                color={member.color}
                avatarSet={member.avatarSet}
                identity={member.id}
                size={112}
                sleeping={!awake}
                call={awake ? pose(member) : undefined}
                voiceLevel={talking ? meetingVoiceLevel : undefined}
              />
              <span className="team-meeting-name">{member.name}</span>
              <span className="team-meeting-state">
                {!awake ? t`Waking up…` : talking ? t`Talking` : thinking ? t`Thinking…` : ""}
              </span>
            </div>
          );
        })}
      </section>

      <div className="team-meeting-captions" ref={captions} aria-live="polite">
        {meeting.lines.map((line) => (
          <Caption
            key={line.id}
            line={line}
            who={line.speaker === "you" ? t`You` : (names.get(line.speaker) ?? "")}
          />
        ))}
        {meeting.heard ? (
          <p className="team-meeting-line" data-you="true" data-live="true">
            <strong>{t`You`}</strong> {meeting.heard}
          </p>
        ) : null}
        {!meeting.lines.length && !meeting.heard && !joining ? (
          <p className="team-meeting-hint">
            {t`Try "Morning everyone, what did you work on yesterday?"`}
          </p>
        ) : null}
      </div>

      <footer className="team-meeting-controls">
        <p className="team-meeting-status" data-error={Boolean(meeting.error)}>
          {meeting.error || status}
        </p>
        <div className="team-meeting-buttons">
          <Button
            variant="secondary"
            size="icon"
            className="team-meeting-button"
            aria-pressed={meeting.muted}
            aria-label={meeting.muted ? t`Unmute` : t`Mute`}
            onClick={() => setMeetingMuted(!meeting.muted)}
          >
            {meeting.muted ? <MicOff aria-hidden /> : <Mic aria-hidden />}
          </Button>
          <Button
            variant="secondary"
            size="icon"
            className="team-meeting-button"
            aria-label={t`Skip and talk`}
            title={t`Skip and talk`}
            disabled={!meeting.speakingId}
            onClick={skipSpeaking}
          >
            <SkipForward aria-hidden />
          </Button>
          <Button
            variant="destructive"
            size="icon"
            className="team-meeting-button team-meeting-leave"
            aria-label={t`End meeting`}
            onClick={endMeeting}
          >
            <PhoneOff aria-hidden />
          </Button>
        </div>
      </footer>
    </div>
  );
}

/** One caption line, with the @tags that decided who answers shown as chips. */
function Caption({ line, who }: { line: MeetingLine; who: string }) {
  const parts = line.text.split(/(@everyone|@[\p{L}\p{N}_-]+(?: [\p{Lu}][\p{L}\p{N}_-]*)*)/u);
  return (
    <p className="team-meeting-line" data-you={line.speaker === "you"}>
      <strong>{who}</strong>{" "}
      {parts.map((part, index) =>
        part.startsWith("@") ? (
          <span key={index} className="team-meeting-tag">
            {part}
          </span>
        ) : (
          <Fragment key={index}>{part}</Fragment>
        ),
      )}
    </p>
  );
}
