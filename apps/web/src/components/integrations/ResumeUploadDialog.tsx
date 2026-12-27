import { ATTACHMENT_MAX_BYTES, attachmentSizeLabel } from "@saygoru/contracts";
import { Button, Dialog, DialogContent, DialogHeader, DialogTitle } from "@saygoru/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { readFileAsBase64 } from "../../lib/pending-attachments";
import { useSpaceQueries } from "../../lib/query";
import { useSpaceRpc } from "../../lib/space-rpc";
import { errorText } from "../../lib/user-error";

export function ResumeUploadDialog({
  onClose,
  onChange,
}: {
  onClose: () => void;
  onChange: () => Promise<unknown>;
}) {
  const rpc = useSpaceRpc();
  const queries = useSpaceQueries();
  const options = queries.resume.library.queryOptions();
  const status = useQuery({ ...options, refetchInterval: 10_000 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);

  async function change(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(errorText(e, "Could not update your résumé library."));
    } finally {
      if (input.current) input.current.value = "";
      try {
        const refreshed = await status.refetch();
        if (status.data?.connected !== refreshed.data?.connected)
          void onChange().catch(() => undefined);
      } finally {
        setBusy(false);
      }
    }
  }
  async function upload(files: File[]) {
    const failures: string[] = [];
    for (const file of files) {
      try {
        if (file.size > ATTACHMENT_MAX_BYTES)
          throw new Error(`Limit: ${attachmentSizeLabel(ATTACHMENT_MAX_BYTES)}`);
        await rpc.resume.upload({ name: file.name, contentBase64: await readFileAsBase64(file) });
      } catch (e) {
        failures.push(file.name + " — " + errorText(e, "Upload failed"));
      }
    }
    if (failures.length) throw new Error(failures.join("\n"));
  }
  async function download(id: string) {
    try {
      const pdf = await rpc.resume.download({ id });
      const bytes = Uint8Array.from(atob(pdf.contentBase64), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = pdf.name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) {
      setError(errorText(e, "Download failed."));
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent className="w-[28rem] max-w-[calc(100%-2rem)]">
        <DialogHeader>
          <img src="/integrations/resume.svg" alt="" width={44} height={44} />
          <DialogTitle>Resume Upload</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          Keep your original résumé and tailored versions together. Your agents can create and save
          PDFs here.
        </p>
        {status.isPending ? (
          <p role="status">Loading…</p>
        ) : status.isError ? (
          <Button onClick={() => void status.refetch()}>Retry loading library</Button>
        ) : (
          <>
            <input
              ref={input}
              type="file"
              multiple
              accept="application/pdf,.pdf"
              aria-label="Résumé PDFs"
              hidden
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                if (files.length) void change(() => upload(files));
              }}
            />
            {status.data.documents.length > 0 ? (
              <ul aria-label="Saved résumés" className="max-h-[45vh] space-y-2 overflow-auto">
                {status.data.documents.map((doc) => (
                  <li
                    key={doc.id}
                    className="flex items-center gap-2 rounded-xl border border-border p-2"
                  >
                    <button
                      type="button"
                      title="Download PDF"
                      className="min-w-0 flex-1 break-words text-left underline"
                      onClick={() => void download(doc.id)}
                    >
                      {doc.name}
                    </button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      aria-label={`Remove ${doc.name}`}
                      onClick={() => {
                        if (window.confirm(`Remove ${doc.name} from your library?`))
                          void change(() => rpc.resume.deleteDocument({ id: doc.id }));
                      }}
                    >
                      Remove
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              status.data.connected && (
                <p role="status">
                  Your library is ready. Upload a PDF or ask an agent to create your first résumé.
                </p>
              )
            )}
            <div className="flex flex-wrap gap-2">
              {!status.data.connected && (
                <Button disabled={busy} onClick={() => void change(() => rpc.resume.connect())}>
                  Connect empty library
                </Button>
              )}
              <Button disabled={busy} onClick={() => input.current?.click()}>
                Upload PDFs
              </Button>
              {status.data.connected && (
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    if (
                      !status.data.documents.length ||
                      window.confirm("Disconnect and remove every saved résumé from this library?")
                    )
                      void change(() => rpc.resume.remove());
                  }}
                >
                  Disconnect
                </Button>
              )}
            </div>
          </>
        )}

        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
