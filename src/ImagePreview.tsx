import { memo, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Action } from "./SlackNative";

export const ImagePreview = memo(function ImagePreview({
  src,
  name,
  onError,
}: {
  src: string;
  name: string;
  onError?: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    if (!open) return;
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, [open]);
  return (
    <>
      <button
        type="button"
        className="sl-preview-trigger"
        aria-label={"Preview " + name}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <img src={src} alt={name} onError={onError} />
      </button>
      {open &&
        createPortal(
          <dialog
            ref={dialog}
            className="sl-image-viewer"
            aria-modal="true"
            aria-label={name}
            onClose={(event) => {
              if (!event.currentTarget.open) setOpen(false);
            }}
            onClick={(event) => {
              if (event.target === event.currentTarget) dialog.current?.close();
            }}
            onKeyDown={(event) => event.stopPropagation()}
          >
            <img src={src} alt={name} />
            <div>
              <Action label="Close preview" onClick={() => dialog.current?.close()} />
            </div>
          </dialog>,
          document.body,
        )}
    </>
  );
});

export const AttachmentImage = memo(function AttachmentImage({ file }: { file: File }) {
  const [src, setSrc] = useState("");
  useLayoutEffect(() => {
    const url = URL.createObjectURL(file);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return src ? <ImagePreview src={src} name={file.name} /> : null;
});
