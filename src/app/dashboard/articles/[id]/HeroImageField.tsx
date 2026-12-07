"use client";

import { useRef, useState } from "react";
import { createClient } from "@/utils/supabase/client";
import { createHeroUploadUrl, saveHeroImage } from "../actions";
import { UploadCloud, Loader2, AlertTriangle, CheckCircle2 } from "lucide-react";

// Hero image: upload a file from the computer (saved to Storage and to the
// article immediately) or paste an image address. The text box stays the
// form field, so "Save changes" keeps whatever is shown here.
export function HeroImageField({ articleId, initialUrl, inputClassName, labelClassName }: {
  articleId: string;
  initialUrl: string;
  inputClassName: string;
  labelClassName: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState(initialUrl);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);

  function readSize(file: File): Promise<{ w: number; h: number }> {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => { resolve({ w: img.naturalWidth, h: img.naturalHeight }); URL.revokeObjectURL(img.src); };
      img.onerror = () => resolve({ w: 0, h: 0 });
      img.src = URL.createObjectURL(file);
    });
  }

  async function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null); setNotice(null); setWarning(null);
    if (file.size > 5 * 1024 * 1024) {
      setError("That image is over 5 MB. Please use a smaller version (about 1600 × 900 is ideal).");
      if (inputRef.current) inputRef.current.value = "";
      return;
    }
    setBusy(true);
    try {
      const { w, h } = await readSize(file);
      if (w && h) {
        if (w < h) setWarning(`This image is portrait (${w} × ${h}). A landscape image (about 1600 × 900) fits best.`);
        else if (w < 1200) setWarning(`This image is ${w} × ${h}. It may look soft — at least 1200 pixels wide is best.`);
      }
      const { bucket, path, token } = await createHeroUploadUrl(articleId, file.name, file.type);
      const supabase = createClient();
      const { error: upErr } = await supabase.storage.from(bucket).uploadToSignedUrl(path, token, file, { contentType: file.type });
      if (upErr) throw upErr;
      const publicUrl = await saveHeroImage(articleId, path);
      setUrl(publicUrl);
      setNotice("Uploaded and saved to the article.");
    } catch (err: any) {
      setError(err?.message || "Upload failed");
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  return (
    <div>
      <label className={labelClassName} htmlFor="hero_image_url">Hero image</label>
      {url && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={url}
          alt="Hero preview"
          className="mb-2 w-full aspect-[16/9] object-cover rounded-xl border border-gray-100 bg-gray-50"
          onError={(e) => { (e.target as HTMLImageElement).style.display = "none"; }}
        />
      )}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={busy}
          className="inline-flex items-center gap-1.5 rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm font-semibold text-primary hover:border-accent/50 hover:text-accent disabled:opacity-50 flex-shrink-0"
        >
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <UploadCloud className="w-4 h-4" />}
          {busy ? "Uploading…" : url ? "Replace image" : "Upload image"}
        </button>
        <input
          id="hero_image_url"
          name="hero_image_url"
          value={url}
          onChange={(e) => { setUrl(e.target.value); setNotice(null); }}
          className={inputClassName}
          placeholder="…or paste an image address (https://…)"
        />
      </div>
      <input ref={inputRef} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={handleFile} />
      <p className="text-xs text-gray-400 mt-1">Landscape, about 1600 × 900, JPG under 5 MB.</p>
      {notice && <p className="text-xs text-emerald-700 mt-1 inline-flex items-center gap-1"><CheckCircle2 className="w-3.5 h-3.5" /> {notice}</p>}
      {warning && <p className="text-xs text-amber-700 mt-1 flex items-start gap-1"><AlertTriangle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" /> {warning}</p>}
      {error && <p className="text-xs text-red-600 mt-1">{error}</p>}
    </div>
  );
}
