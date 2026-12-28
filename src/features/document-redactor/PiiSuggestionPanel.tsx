import { useEffect, useState, type KeyboardEvent } from 'react';
import { Button } from '../../components/ui/button';
import { UtilityNotice } from '../../components/UtilitySurface';
import { parseCustomWords, type PhoneMaskMode, type PiiCategory, type PiiScanResult, type PiiSuggestion, type RrnMaskMode } from './piiDetector.ts';

export interface PiiCopy {
  title: string;
  description: string;
  scan: string;
  scanning: string;
  rescan: string;
  reviewNotice: string;
  imageOnly: string;
  noTextLayer: string;
  none: string;
  summary: string;
  categoryAll: string;
  categoryRrn: string;
  categoryPhone: string;
  categoryEmail: string;
  categoryBizno: string;
  categoryFinancial: string;
  categoryCustom: string;
  strict: string;
  rrnModeLabel: string;
  rrnModeRear7: string;
  rrnModeRear6: string;
  rrnModeFull: string;
  rrnGenderNotice: string;
  phoneModeLabel: string;
  phoneModeFull: string;
  phoneModeMiddle: string;
  phoneAdjacentNotice: string;
  includeBizno: string;
  customWordsLabel: string;
  customWordsHelp: string;
  customWordsRescanHint: string;
  customWordsLimits: string;
  customWordsIgnoredShort: string;
  customWordsIgnoredLong: string;
  customWordsTruncated: string;
  zoomNotice: string;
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
  rrnMode: RrnMaskMode;
  phoneMode: PhoneMaskMode;
  includeBizno: boolean;
  customWordsText: string;
  selected: ReadonlySet<string>;
  activeId: string;
  disabled?: boolean;
  labels: PiiCopy;
  isApplied(suggestion: PiiSuggestion): boolean;
  onScan(strict: boolean): void;
  onToggleStrict(next: boolean): void;
  onRrnModeChange(next: RrnMaskMode): void;
  onPhoneModeChange(next: PhoneMaskMode): void;
  onIncludeBiznoChange(next: boolean): void;
  onCustomWordsChange(next: string): void;
  onToggle(id: string): void;
  onSelectAll(ids: readonly string[], checked: boolean): void;
  onFocus(suggestion: PiiSuggestion): void;
  onApply(): void;
}

const CATEGORIES: readonly PiiCategory[] = ['rrn', 'phone', 'email', 'financial'];

export function PiiSuggestionPanel({
  kind, scan, scanning, strict, rrnMode, phoneMode, includeBizno, customWordsText, selected, activeId, disabled, labels, isApplied,
  onScan, onToggleStrict, onRrnModeChange, onPhoneModeChange, onIncludeBiznoChange, onCustomWordsChange,
  onToggle, onSelectAll, onFocus, onApply,
}: Props) {
  const [filter, setFilter] = useState<PiiCategory | 'all'>('all');
  const [focusedIndex, setFocusedIndex] = useState(0);
  const suggestions = scan?.suggestions ?? [];
  const counts: Record<PiiCategory, number> = {
    rrn: suggestions.filter(item => item.category === 'rrn').length,
    phone: suggestions.filter(item => item.category === 'phone').length,
    email: suggestions.filter(item => item.category === 'email').length,
    bizno: suggestions.filter(item => item.category === 'bizno').length,
    financial: suggestions.filter(item => item.category === 'financial').length,
    custom: suggestions.filter(item => item.category === 'custom').length,
  };
  useEffect(() => {
    if ((filter === 'bizno' && counts.bizno === 0) || (filter === 'custom' && counts.custom === 0))
      setFilter('all');
  }, [filter, counts.bizno, counts.custom]);
  const filterCategories: readonly PiiCategory[] = [
    ...CATEGORIES,
    ...(counts.bizno > 0 ? ['bizno'] as const : []),
    ...(counts.custom > 0 ? ['custom'] as const : []),
  ];
  const effectiveFilter = filter === 'all' || counts[filter] > 0 ? filter : 'all';
  const visible = effectiveFilter === 'all' ? suggestions : suggestions.filter(item => item.category === effectiveFilter);
  const visibleSelected = visible.filter(item => selected.has(item.id)).length;
  const allChecked = visible.length > 0 && visibleSelected === visible.length;
  const applicable = suggestions.filter(item => selected.has(item.id) && !isApplied(item)).length;
  const rowFocus = Math.min(focusedIndex, Math.max(0, visible.length - 1));
  const optionsDisabled = Boolean(disabled) || kind !== 'pdf' || scanning;
  const customParse = parseCustomWords(customWordsText);
  const customNotices: string[] = [];
  if (customParse.ignoredShortCount > 0)
    customNotices.push(labels.customWordsIgnoredShort.replace('{{count}}', String(customParse.ignoredShortCount)));
  if (customParse.ignoredLongCount > 0)
    customNotices.push(labels.customWordsIgnoredLong.replace('{{count}}', String(customParse.ignoredLongCount)));
  if (customParse.truncatedCount > 0)
    customNotices.push(labels.customWordsTruncated.replace('{{count}}', String(customParse.truncatedCount)));

  const categoryLabel = (category: PiiCategory) => {
    switch (category) {
      case 'rrn': return labels.categoryRrn;
      case 'phone': return labels.categoryPhone;
      case 'email': return labels.categoryEmail;
      case 'bizno': return labels.categoryBizno;
      case 'financial': return labels.categoryFinancial;
      case 'custom': return labels.categoryCustom;
    }
  };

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
    <div className="redactor-pii-options">
      <div className="redactor-pii-option-row">
        <label className="redactor-pii-field">
          <span>{labels.rrnModeLabel}</span>
          <select data-testid="redactor-rrn-mode" value={rrnMode} disabled={optionsDisabled}
            onChange={event => onRrnModeChange(event.target.value as RrnMaskMode)}>
            <option value="rear7">{labels.rrnModeRear7}</option>
            <option value="rear6">{labels.rrnModeRear6}</option>
            <option value="full">{labels.rrnModeFull}</option>
          </select>
        </label>
        <p className="redactor-pii-hint">{labels.rrnGenderNotice}</p>
      </div>
      <div className="redactor-pii-option-row">
        <label className="redactor-pii-field">
          <span>{labels.phoneModeLabel}</span>
          <select data-testid="redactor-phone-mode" value={phoneMode} disabled={optionsDisabled}
            onChange={event => onPhoneModeChange(event.target.value as PhoneMaskMode)}>
            <option value="full">{labels.phoneModeFull}</option>
            <option value="middle">{labels.phoneModeMiddle}</option>
          </select>
        </label>
        <p className="redactor-pii-hint">{labels.phoneAdjacentNotice}</p>
      </div>
      <label className="redactor-pii-check">
        <input type="checkbox" data-testid="redactor-include-bizno" checked={includeBizno} disabled={optionsDisabled}
          onChange={event => onIncludeBiznoChange(event.target.checked)} />{labels.includeBizno}
      </label>
      <label className="redactor-pii-field">
        <span>{labels.customWordsLabel}</span>
        <textarea data-testid="redactor-custom-words" rows={3} value={customWordsText} disabled={optionsDisabled}
          onChange={event => onCustomWordsChange(event.target.value)} />
        <span className="redactor-pii-hint">{labels.customWordsHelp}</span>
        <span className="redactor-pii-hint">{labels.customWordsRescanHint}</span>
      </label>
      <p className="redactor-pii-hint">{labels.customWordsLimits}</p>
      {customNotices.length > 0 && <p className="redactor-pii-warning" role="status" data-testid="redactor-custom-words-notice">{customNotices.join(' ')}</p>}
    </div>
    <p className="redactor-pii-hint">{labels.zoomNotice}</p>
    <div className="redactor-toolbar">
      <Button type="button" variant="secondary" data-testid="redactor-scan-pii"
        disabled={kind !== 'pdf' || scanning || disabled}
        onClick={() => onScan(strict)}>{scanning ? labels.scanning : scan ? labels.rescan : labels.scan}</Button>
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
        .replace('{{bizno}}', String(counts.bizno))
        .replace('{{financial}}', String(counts.financial))
        .replace('{{custom}}', String(counts.custom))}</p>
      <div className="redactor-toolbar" role="group" aria-label={labels.categoryAll}>
        <Button type="button" size="sm" variant={effectiveFilter === 'all' ? 'default' : 'secondary'} aria-pressed={effectiveFilter === 'all'}
          onClick={() => { setFilter('all'); setFocusedIndex(0); }}>{labels.categoryAll}</Button>
        {filterCategories.map(category => <Button key={category} type="button" size="sm"
          variant={effectiveFilter === category ? 'default' : 'secondary'} aria-pressed={effectiveFilter === category}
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
          const applied = isApplied(item);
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
