import { useState, type KeyboardEvent } from 'react';
import { Button } from '../../components/ui/button';
import { UtilityNotice } from '../../components/UtilitySurface';
import type { PiiCategory, PiiScanResult, PiiSuggestion } from './piiDetector.ts';
import type { MaskRect } from './types.ts';

export interface PiiCopy {
  title: string;
  description: string;
  scan: string;
  scanning: string;
  reviewNotice: string;
  imageOnly: string;
  noTextLayer: string;
  none: string;
  summary: string;
  categoryAll: string;
  categoryRrn: string;
  categoryPhone: string;
  categoryEmail: string;
  categoryFinancial: string;
  strict: string;
  selectAll: string;
  clearSelection: string;
  selectCategory: string;
  listLabel: string;
  itemAria: string;
  page: string;
  added: string;
  apply: string;
  keyboardHelp: string;
}

interface Props {
  kind: 'pdf' | 'image';
  scan: PiiScanResult | null;
  scanning: boolean;
  strict: boolean;
  selected: ReadonlySet<string>;
  activeId: string;
  disabled?: boolean;
  labels: PiiCopy;
  isApplied(rect: MaskRect): boolean;
  onScan(strict: boolean): void;
  onToggleStrict(next: boolean): void;
  onToggle(id: string): void;
  onSelectAll(ids: readonly string[], checked: boolean): void;
  onFocus(suggestion: PiiSuggestion): void;
  onApply(): void;
}

const CATEGORIES: readonly PiiCategory[] = ['rrn', 'phone', 'email', 'financial'];

export function PiiSuggestionPanel({
  kind, scan, scanning, strict, selected, activeId, disabled, labels, isApplied,
  onScan, onToggleStrict, onToggle, onSelectAll, onFocus, onApply,
}: Props) {
  const [filter, setFilter] = useState<PiiCategory | 'all'>('all');
  const [focusedIndex, setFocusedIndex] = useState(0);
  const suggestions = scan?.suggestions ?? [];
  const counts = {
    rrn: suggestions.filter(item => item.category === 'rrn').length,
    phone: suggestions.filter(item => item.category === 'phone').length,
    email: suggestions.filter(item => item.category === 'email').length,
    financial: suggestions.filter(item => item.category === 'financial').length,
  };
  const visible = filter === 'all' ? suggestions : suggestions.filter(item => item.category === filter);
  const visibleSelected = visible.filter(item => selected.has(item.id)).length;
  const allChecked = visible.length > 0 && visibleSelected === visible.length;
  const applicable = suggestions.filter(item => selected.has(item.id) && !isApplied(item.rect)).length;
  const categoryLabel = (category: PiiCategory) => labels[`category${category[0].toUpperCase()}${category.slice(1)}` as 'categoryRrn'];
  const rowFocus = Math.min(focusedIndex, Math.max(0, visible.length - 1));

  const handleKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    const target = event.target as HTMLElement;
    if (target !== event.currentTarget) {
      if (['BUTTON', 'SELECT', 'TEXTAREA'].includes(target.tagName))
        return;
      if (target.tagName === 'INPUT' && (target as HTMLInputElement).type !== 'checkbox')
        return;
    }
    if (visible.length === 0)
      return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setFocusedIndex((rowFocus + 1) % visible.length);
    }
    else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setFocusedIndex((rowFocus - 1 + visible.length) % visible.length);
    }
    else if (event.key === 'Enter') {
      event.preventDefault();
      const item = visible[rowFocus];
      if (item) onFocus(item);
    }
    else if (event.key === ' ') {
      event.preventDefault();
      const item = visible[rowFocus];
      if (item) onToggle(item.id);
    }
  };

  return <div className="redactor-pii-panel">
    <div className="redactor-toolbar">
      <Button type="button" variant="secondary" data-testid="redactor-scan-pii"
        disabled={kind !== 'pdf' || scanning || disabled}
        onClick={() => onScan(strict)}>{scanning ? labels.scanning : labels.scan}</Button>
      <label className="redactor-pii-strict">
        <input type="checkbox" checked={strict} disabled={kind !== 'pdf' || scanning || disabled}
          onChange={event => onToggleStrict(event.target.checked)} />{labels.strict}
      </label>
    </div>
    {kind !== 'pdf' && <UtilityNotice>{labels.imageOnly}</UtilityNotice>}
    {scan && !scan.hasTextLayer && <UtilityNotice>{labels.noTextLayer}</UtilityNotice>}
    {scan && scan.hasTextLayer && suggestions.length === 0 && <UtilityNotice>{labels.none}</UtilityNotice>}
    {suggestions.length > 0 && <>
      <UtilityNotice>{labels.reviewNotice}</UtilityNotice>
      <p className="redactor-pii-summary">{labels.summary
        .replace('{{rrn}}', String(counts.rrn))
        .replace('{{phone}}', String(counts.phone))
        .replace('{{email}}', String(counts.email))
        .replace('{{financial}}', String(counts.financial))}</p>
      <div className="redactor-toolbar" role="group" aria-label={labels.categoryAll}>
        <Button type="button" size="sm" variant={filter === 'all' ? 'default' : 'secondary'} aria-pressed={filter === 'all'}
          onClick={() => { setFilter('all'); setFocusedIndex(0); }}>{labels.categoryAll}</Button>
        {CATEGORIES.map(category => <Button key={category} type="button" size="sm"
          variant={filter === category ? 'default' : 'secondary'} aria-pressed={filter === category}
          onClick={() => { setFilter(category); setFocusedIndex(0); }}>{categoryLabel(category)}</Button>)}
      </div>
      <label className="redactor-pii-select-all">
        <input type="checkbox" checked={allChecked} disabled={disabled}
          aria-label={allChecked ? labels.clearSelection : labels.selectAll}
          onChange={event => onSelectAll(visible.map(item => item.id), event.target.checked)} />
        {allChecked ? labels.clearSelection : labels.selectAll}
      </label>
      <ul data-testid="redactor-pii-list" role="listbox" aria-label={labels.listLabel} tabIndex={0}
        aria-activedescendant={visible[rowFocus] ? `redactor-pii-option-${visible[rowFocus].id}` : undefined}
        className="redactor-pii-list" onKeyDown={handleKeyDown}>
        {visible.map((item, index) => {
          const applied = isApplied(item.rect);
          return <li key={item.id} id={`redactor-pii-option-${item.id}`} role="option"
            aria-selected={selected.has(item.id)}
            className={`redactor-pii-item${activeId === item.id ? ' is-active' : ''}${index === rowFocus ? ' is-focused' : ''}`}>
            <input type="checkbox" checked={selected.has(item.id)} disabled={disabled}
              aria-label={labels.itemAria
                .replace('{{category}}', categoryLabel(item.category))
                .replace('{{preview}}', item.maskedPreview)
                .replace('{{page}}', String(item.pageIndex + 1))}
              onChange={() => onToggle(item.id)} />
            <button type="button" className="redactor-pii-jump" onClick={() => { setFocusedIndex(index); onFocus(item); }}>
              <span className="redactor-pii-category">{categoryLabel(item.category)}</span>
              <span className="redactor-pii-preview">{item.maskedPreview}</span>
              <span className="redactor-pii-page">{labels.page.replace('{{page}}', String(item.pageIndex + 1))}</span>
              {applied && <span className="redactor-pii-applied">{labels.added}</span>}
            </button>
          </li>;
        })}
      </ul>
      <p className="redactor-pii-help">{labels.keyboardHelp}</p>
      <Button type="button" data-testid="redactor-apply-pii" disabled={applicable === 0 || disabled}
        onClick={onApply}>{labels.apply.replace('{{count}}', String(applicable))}</Button>
    </>}
  </div>;
}
