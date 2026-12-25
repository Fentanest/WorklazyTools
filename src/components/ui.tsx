import { isFileDrag, useFileDropTarget } from "./FileDropProvider";
import { Check, FilePlus2, LoaderCircle, UploadCloud, X } from "lucide-react";
import {
  type ChangeEvent,
  type DragEvent,
  type ReactNode,
  useId,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import type { ToolAccent } from "../app/toolRegistry";
import { cn } from "../lib/utils";
import { DropZoneHint } from "./DropZoneHint";
import { Button } from "./ui/button";
import { Card } from "./ui/card";
import { Switch } from "./ui/switch";
import { ToggleGroup, ToggleGroupItem } from "./ui/toggle-group";

const accentButtonClasses = {
  green: "bg-primary text-primary-foreground shadow-md shadow-primary/20 hover:bg-primary/90 focus-visible:border-primary focus-visible:ring-primary/30",
  blue: "bg-primary text-primary-foreground shadow-md shadow-primary/20 hover:bg-primary/90 focus-visible:border-primary focus-visible:ring-primary/30",
  violet: "bg-primary text-primary-foreground shadow-md shadow-primary/20 hover:bg-primary/90 focus-visible:border-primary focus-visible:ring-primary/30",
  orange: "bg-primary text-primary-foreground shadow-md shadow-primary/20 hover:bg-primary/90 focus-visible:border-primary focus-visible:ring-primary/30",
  pink: "bg-primary text-primary-foreground shadow-md shadow-primary/20 hover:bg-primary/90 focus-visible:border-primary focus-visible:ring-primary/30",
  sky: "bg-primary text-primary-foreground shadow-md shadow-primary/20 hover:bg-primary/90 focus-visible:border-primary focus-visible:ring-primary/30",
  coral: "bg-primary text-primary-foreground shadow-md shadow-primary/20 hover:bg-primary/90 focus-visible:border-primary focus-visible:ring-primary/30",
} satisfies Record<ToolAccent, string>;

const accentSoftClasses = {
  green: "bg-[var(--brand-soft)] text-[var(--brand-on-bg)]",
  blue: "bg-[var(--brand-soft)] text-[var(--brand-on-bg)]",
  violet: "bg-[var(--brand-soft)] text-[var(--brand-on-bg)]",
  orange: "bg-[var(--brand-soft)] text-[var(--brand-on-bg)]",
  pink: "bg-[var(--brand-soft)] text-[var(--brand-on-bg)]",
  sky: "bg-[var(--brand-soft)] text-[var(--brand-on-bg)]",
  coral: "bg-[var(--brand-soft)] text-[var(--brand-on-bg)]",
} satisfies Record<ToolAccent, string>;

const accentDraggingClasses = {
  green: "border-primary bg-[var(--brand-soft)]",
  blue: "border-primary bg-[var(--brand-soft)]",
  violet: "border-primary bg-[var(--brand-soft)]",
  orange: "border-primary bg-[var(--brand-soft)]",
  pink: "border-primary bg-[var(--brand-soft)]",
  sky: "border-primary bg-[var(--brand-soft)]",
  coral: "border-primary bg-[var(--brand-soft)]",
} satisfies Record<ToolAccent, string>;

const accentResultClasses = {
  green: "border-[var(--brand-border)] bg-[var(--brand-soft)]",
  blue: "border-[var(--brand-border)] bg-[var(--brand-soft)]",
  violet: "border-[var(--brand-border)] bg-[var(--brand-soft)]",
  orange: "border-[var(--brand-border)] bg-[var(--brand-soft)]",
  pink: "border-[var(--brand-border)] bg-[var(--brand-soft)]",
  sky: "border-[var(--brand-border)] bg-[var(--brand-soft)]",
  coral: "border-[var(--brand-border)] bg-[var(--brand-soft)]",
} satisfies Record<ToolAccent, string>;

export function PageHeader({ eyebrow, title, description, children, intro }: {
  eyebrow: string;
  title: string;
  description: string;
  children?: ReactNode;
  intro?: ReactNode;
}) {
  return (
    <header data-ui-component="page-header" className={cn("ui-page-header mb-6 flex flex-col items-start gap-3 sm:flex-row sm:items-end sm:justify-between sm:gap-6", intro && "min-[821px]:flex-wrap min-[821px]:gap-y-0!")}>
      <div className={cn("min-w-0", intro && "min-[821px]:basis-0 min-[821px]:grow")}>
        <p className="mb-2 text-sm font-extrabold tracking-[.14em] text-muted-foreground">{eyebrow}</p>
        <h1 className="font-heading text-4xl font-medium tracking-tight sm:text-5xl">{title}</h1>
        <p className="ui-page-description mt-3 max-w-2xl text-base leading-relaxed text-muted-foreground">{description}</p>
      </div>
      {children}
      {intro && <div className="w-full basis-full empty:hidden">{intro}</div>}
    </header>
  );
}

export function SectionCard({ title, description, step, children, className = "", "data-testid": dataTestId }: {
  title: string;
  description?: string;
  step?: number;
  children: ReactNode;
  className?: string;
  "data-testid"?: string;
}) {
  return (
    <Card
      as="section"
      data-ui-component="section-card"
      data-testid={dataTestId}
      className={cn(
        "ui-section-card gap-0 overflow-visible rounded-4xl p-6",
        className,
      )}
    >
      <div className="ui-section-heading mb-5">
        {step && <span className="ui-step-number rounded-lg">{step}</span>}
        <div><h2 className="font-heading font-medium">{title}</h2>{description && <p className="text-muted-foreground">{description}</p>}</div>
      </div>
      {children}
    </Card>
  );
}

export function SegmentedControl<T extends string>({ value, options, onChange, label }: {
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <ToggleGroup
      data-ui-component="segmented-control"
      className="ui-segmented-control grid w-full grid-flow-col auto-cols-fr rounded-full bg-muted p-1"
      value={[value]}
      onValueChange={(nextValues) => {
        const nextValue = nextValues.at(-1) as T | undefined;
        if (nextValue !== undefined) onChange(nextValue);
      }}
      aria-label={label}
      spacing={1}
    >
      {options.map((option) => (
        <ToggleGroupItem
          key={option.value}
          value={option.value}
          className={cn("min-w-0 flex-1 rounded-3xl px-3 text-muted-foreground max-[620px]:min-h-11", value === option.value && "ui-selected")}
        >
          {option.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

export function ToggleRow({ label, description, checked, onChange, disabled = false }: {
  label: string;
  description?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  const controlId = useId();
  const descriptionId = useId();
  return (
    <div data-ui-component="toggle-row" className="flex min-h-[54px] w-full items-center justify-between gap-[15px] border-t border-border bg-white/30 px-[13px] py-[9px] text-left first:border-t-0 dark:bg-white/[.025]">
      <label className="flex min-w-0 cursor-pointer flex-col" htmlFor={controlId}><strong className="text-sm">{label}</strong>{description && <small className="mt-[3px] text-sm leading-[1.45] text-muted-foreground" id={descriptionId}>{description}</small>}</label>
      <Switch
        id={controlId}
        data-ui-part="toggle-switch"
        checked={checked}
        onCheckedChange={(nextChecked) => onChange(nextChecked)}
        aria-label={label}
        aria-describedby={description ? descriptionId : undefined}
        disabled={disabled}
        nativeButton
        render={<button type="button" />}
      />
    </div>
  );
}

interface FileDropZoneProps {
  label?: string;
  hint: string;
  accept: string;
  multiple?: boolean;
  files: File[];
  onFiles: (files: File[]) => void | Promise<void>;
  /** Opt-in delta contract; existing consumers still receive the merged list. */
  onNewFiles?: (files: File[]) => void | Promise<void>;
  accent?: ToolAccent;
  disabled?: boolean;
}

export function FileDropZone({ label, hint, accept, multiple = false, files, onFiles, onNewFiles, accent = "blue", disabled = false }: FileDropZoneProps) {
  const { t } = useTranslation("common");
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const dropRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const processing = useRef(false);
  const [pending, setPending] = useState(false);
  const selectionGeneration = useRef(0);
  const blocked = disabled || pending;
  const accessibleName = t("files.selectOrDrop", { label: label || t("files.generic"), action: multiple && files.length ? t("files.add") : t("files.select") });

  const appendFiles = async (incoming: FileList | File[] | null) => {
    if (!incoming || disabled || processing.current) return;
    processing.current = true; setPending(true);
    const next = Array.from(incoming);
    try {
      if (onNewFiles) await onNewFiles(multiple ? next : next.slice(0, 1));
      else await onFiles(multiple ? [...files, ...next] : next.slice(0, 1));
    } finally { processing.current = false; setPending(false); }
  };

  useFileDropTarget({ element: () => dropRef.current, label: () => label || accessibleName, accept, disabled: blocked,
    receive: incoming => appendFiles(incoming) });

  const handleChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const selectedFiles = input.files;
    const generation = ++selectionGeneration.current;
    try {
      await appendFiles(selectedFiles);
    } finally {
      // Await the consumer before resetting; an older event must not clear a newer selection.
      if (generation === selectionGeneration.current) input.value = "";
    }
  };

  const handleDrop = async (event: DragEvent<HTMLElement>) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    setDragging(false);
    await appendFiles(event.dataTransfer.files);
  };

  const handleDragLeave = (event: DragEvent<HTMLElement>) => {
    const nextTarget = event.relatedTarget;
    if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) return;
    setDragging(false);
  };

  return (
    <div ref={dropRef} data-ui-component="file-drop-zone" className="ui-drop-zone-wrap" aria-busy={pending}>
      {label && <label className="mb-2 ml-0.5 block text-sm font-bold" htmlFor={id}>{label}</label>}
      <input ref={inputRef} id={id} className="sr-only" type="file" accept={accept} multiple={multiple} disabled={blocked} aria-label={accessibleName} onChange={handleChange} />
      <Card
        data-ui-part="drop-target"
        className={cn(
          "relative min-h-28 flex-row items-center gap-3 overflow-visible rounded-4xl border border-dashed border-border bg-muted/40 p-4 shadow-none ring-0 transition-[border-color,background-color,transform] max-[620px]:flex-wrap max-[620px]:items-start [:where(.ui-drop-zone-wrap:has(>input:focus-visible))_&]:ring-3 [:where(.ui-drop-zone-wrap:has(>input:focus-visible))_&]:ring-ring/35 [:where(.ui-drop-zone-wrap:has(>input:focus-visible))_&]:border-ring",
          dragging && ["scale-[.995]", accentDraggingClasses[accent]],
          blocked && "cursor-not-allowed opacity-50",
        )}
        onDragEnter={(event) => { if (!isFileDrag(event)) return; event.preventDefault(); if (!blocked) setDragging(true); }}
        onDragOver={(event) => {
          if (!isFileDrag(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = blocked ? "none" : "copy";
          if (!blocked) setDragging(true);
        }}
        onDragLeave={handleDragLeave}
        onDrop={(event) => { void handleDrop(event); }}
      >
        <span className={cn("grid size-[43px] shrink-0 place-items-center rounded-2xl", accentSoftClasses[accent])}>{files.length ? <FilePlus2 size={25} /> : <UploadCloud size={25} />}</span>
        <div className="min-w-0 flex-1 max-[620px]:min-w-[calc(100%-60px)]" aria-live="polite"><strong className="mb-1 block text-[15px]">{files.length ? `${t("files.selected", { count: files.length })}${multiple ? ` · ${t("files.keepAdding")}` : ""}` : t("files.dropHere")}</strong><DropZoneHint>{hint}</DropZoneHint></div>
        <Button className="h-10 rounded-2xl font-semibold max-[620px]:h-11 max-[620px]:w-full" variant="secondary" size="lg" disabled={blocked} onClick={() => inputRef.current?.click()}>{multiple && files.length ? t("actions.addFiles") : t("actions.selectFile")}</Button>
        {files.length > 0 && <em className="absolute right-3 bottom-2 flex items-center gap-1 text-[13px] font-bold not-italic text-green-700 max-[620px]:static max-[620px]:-mt-1 max-[620px]:w-full max-[620px]:justify-center dark:text-green-300" key={files.length}><Check size={12} /> {t("files.added")}</em>}
      </Card>
    </div>
  );
}

export function FileList({ files, onRemove, accent = "blue" }: {
  files: File[];
  onRemove: (index: number) => void;
  accent?: ToolAccent;
}) {
  const { t } = useTranslation("common");
  if (!files.length) return null;
  return (
    <Card as="ul" data-ui-component="file-list" className="mt-[11px] gap-0 overflow-hidden rounded-3xl border border-border py-0 shadow-sm ring-0">
      {files.map((file, index) => (
        <li className="flex min-h-[53px] items-center gap-2.5 border-t border-border bg-white/40 p-2 first:border-t-0 dark:bg-white/[.025]" key={`${file.name}-${file.lastModified}-${index}`}>
          <span className={cn("grid h-[31px] w-10 place-items-center rounded-lg text-xs font-extrabold", accentSoftClasses[accent], "text-foreground")}>{file.name.split(".").pop()?.slice(0, 4).toUpperCase()}</span>
          <span className="min-w-0 flex-1"><strong className="block overflow-hidden text-ellipsis whitespace-nowrap text-sm">{file.name}</strong><small className="mt-1 block overflow-hidden text-ellipsis whitespace-nowrap text-sm text-muted-foreground">{formatBytes(file.size)}</small></span>
          <Button className="size-[31px] rounded-full text-muted-foreground hover:bg-red-500/10 hover:text-red-600 max-[620px]:size-11" variant="ghost" size="icon-sm" onClick={() => onRemove(index)} aria-label={t("files.remove", { name: file.name })}><X size={17} /></Button>
        </li>
      ))}
    </Card>
  );
}

export function PrimaryButton({ children, disabled = false, loading = false, onClick, accent = "blue" }: {
  children: ReactNode;
  disabled?: boolean;
  loading?: boolean;
  onClick: () => void;
  accent?: ToolAccent;
}) {
  return (
    <Button
      data-ui-component="primary-button"
      className={cn("h-12 w-[100%] rounded-2xl text-[15px] font-bold", accentButtonClasses[accent])}
      size="lg"
      disabled={disabled || loading}
      aria-busy={loading}
      onClick={onClick}
    >
      {loading && <LoaderCircle className="animate-spin" size={19} aria-hidden="true" />}
      {children}
    </Button>
  );
}

export function ResultCard({ title, message, accent = "blue", children }: {
  title: string;
  message: string;
  accent?: ToolAccent;
  children?: ReactNode;
}) {
  const { t } = useTranslation("common");
  return (
    <Card as="section" data-ui-component="result-card" className={cn(`ui-result-card ui-accent-${accent}`, "grid grid-cols-[auto_minmax(0,1fr)] gap-4 rounded-4xl border p-6 shadow-sm ring-0", accentResultClasses[accent])} aria-live="polite">
      <span className={cn("ui-result-icon rounded-2xl", accentButtonClasses[accent])}><Check size={24} /></span>
      <div><p className="mb-2 text-sm font-extrabold tracking-[.14em] text-muted-foreground">{t("status.complete")}</p><h2 className="font-heading font-medium">{title}</h2><p>{message}</p>{children}</div>
    </Card>
  );
}

export function formatBytes(bytes: number) {
  if (!bytes) return "0 KB";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
