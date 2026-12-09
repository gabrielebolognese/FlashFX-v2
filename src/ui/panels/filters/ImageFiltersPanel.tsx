import { useState, useCallback, Fragment } from 'react';
import { ChevronRight, Search, RotateCcw, Upload, ChevronUp, ChevronDown, X, Eye, EyeOff, Layers, Lock, Bookmark, Sparkles, SlidersHorizontal } from 'lucide-react';
import { FILTER_CATEGORIES, type FilterDef, type FilterCategory } from './filterDefinitions';
import type { ImageLayer, AdjustmentLayer, VideoLayer, Scene3DLayer, LayerEffect } from '../../../core/types';

// The panel edits an image, video (B91) or 3D scene (B95) layer's own filters / effect stack, or an adjustment
// layer's (B11b-gpu), whose stack applies to everything below it. All carry `filters` (partial on an
// adjustment / video / scene), `effects`, `blur` and `glow`.
type FilterableLayer = ImageLayer | AdjustmentLayer | VideoLayer | Scene3DLayer;
import { useEditorStore } from '../../../store/editor';
import { useEffectPresetStore } from '../../../store/effectPresets';
import { STYLIZE_PRESETS, applyStylizePreset, type StylizePreset } from '../../../core/effects/stylizePresets';
import { GLITCH_PRESETS } from '../../../core/effects/glitchPresets';
import { LIGHT_PRESETS } from '../../../core/effects/lightPresets';
import { DEFORM_PRESETS } from '../../../core/effects/deformPresets';
import { getEffectDef, getEffectDefByType, isLegacyFilter, type EffectParamMeta } from '../../../core/effects/effectRegistry';
import { isWireFilter, buildWire, readWireValue } from '../../../core/effects/wireEffects';

// Flat filter-id → display label, so the applied-effects list can name a stacked
// effect from its frozen numeric type (type → registry def id → label).
const EFFECT_ID_TO_LABEL: Record<string, string> = {};
for (const cat of FILTER_CATEGORIES) for (const f of cat.filters) EFFECT_ID_TO_LABEL[f.id] = f.label;

// A filter actually renders iff it routes to the legacy uniforms, a blur/glow wire
// effect, or the effect stack. Anything else is not yet wired to the renderer - we
// lock it honestly rather than showing a slider that does nothing.
function isFilterReal(id: string): boolean {
  return isLegacyFilter(id) || isWireFilter(id) || !!getEffectDef(id);
}

interface FilterValues {
  [filterId: string]: number | string;
}

export function ImageFiltersPanel({ layer }: { layer: FilterableLayer }) {
  const updateLayerProperty = useEditorStore((s) => s.updateLayerProperty);
  const setLayerEffectParam = useEditorStore((s) => s.setLayerEffectParam);
  const removeLayerEffect = useEditorStore((s) => s.removeLayerEffect);
  const reorderLayerEffect = useEditorStore((s) => s.reorderLayerEffect);
  const toggleLayerEffect = useEditorStore((s) => s.toggleLayerEffect);
  const [expandedCategories, setExpandedCategories] = useState<Set<string>>(new Set(['essentials']));
  const [searchQuery, setSearchQuery] = useState('');
  // Local state is only used for filters that are not yet implemented (no
  // registry entry) so their sliders still respond; implemented filters read
  // their value straight from the layer (the source of truth).
  const [filterValues, setFilterValues] = useState<FilterValues>({});

  const toggleCategory = useCallback((categoryId: string) => {
    setExpandedCategories((prev) => {
      const next = new Set(prev);
      if (next.has(categoryId)) {
        next.delete(categoryId);
      } else {
        next.add(categoryId);
      }
      return next;
    });
  }, []);

  const handleFilterChange = useCallback((filterId: string, value: number) => {
    if (isLegacyFilter(filterId)) {
      updateLayerProperty(layer.id, `filters.${filterId}`, value);
      return;
    }
    // "Wire" filters (blur/glow) drive the layer's LayerBlur/LayerGlow property
    // (and the renderer's real RTT passes), not the effect stack.
    if (isWireFilter(filterId)) {
      const w = buildWire(filterId, value);
      if (w) updateLayerProperty(layer.id, w.path, w.value);
      return;
    }
    const def = getEffectDef(filterId);
    if (def) {
      setLayerEffectParam(layer.id, def.type, 0, value, def.defaults);
      return;
    }
    // Not implemented yet - keep local UI state so the slider still moves.
    setFilterValues((prev) => ({ ...prev, [filterId]: value }));
  }, [layer.id, updateLayerProperty, setLayerEffectParam]);

  const handleResetFilter = useCallback((filter: FilterDef) => {
    const defaultVal = filter.defaultValue ?? 0;
    if (isLegacyFilter(filter.id)) {
      updateLayerProperty(layer.id, `filters.${filter.id}`, defaultVal);
      return;
    }
    if (isWireFilter(filter.id)) {
      // value 0 → disabled LayerBlur/LayerGlow (renderer skips it).
      const w = buildWire(filter.id, 0);
      if (w) updateLayerProperty(layer.id, w.path, w.value);
      return;
    }
    const def = getEffectDef(filter.id);
    if (def) {
      removeLayerEffect(layer.id, def.type);
      return;
    }
    setFilterValues((prev) => ({ ...prev, [filter.id]: defaultVal }));
  }, [layer.id, updateLayerProperty, removeLayerEffect]);

  const getFilterValue = useCallback((filter: FilterDef): number => {
    if (isLegacyFilter(filter.id)) {
      return ((layer.filters ?? {}) as Record<string, number | undefined>)[filter.id] ?? filter.defaultValue ?? 0;
    }
    if (isWireFilter(filter.id)) {
      return readWireValue(filter.id, layer);
    }
    const def = getEffectDef(filter.id);
    if (def) {
      const e = layer.effects?.find((x) => x.type === def.type);
      return e ? (e.params[0] ?? filter.defaultValue ?? 0) : (filter.defaultValue ?? 0);
    }
    if (filterValues[filter.id] !== undefined) return filterValues[filter.id] as number;
    return filter.defaultValue ?? 0;
  }, [filterValues, layer.filters, layer.effects, layer.blur, layer.glow]);

  const filteredCategories = searchQuery.trim()
    ? FILTER_CATEGORIES.map((cat) => ({
        ...cat,
        filters: cat.filters.filter((f) =>
          f.label.toLowerCase().includes(searchQuery.toLowerCase())
        ),
      })).filter((cat) => cat.filters.length > 0)
    : FILTER_CATEGORIES;

  const totalActive = FILTER_CATEGORIES.flatMap((c) => c.filters)
    .filter((f) => getFilterValue(f) !== (f.defaultValue ?? 0)).length;

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Header with search */}
      <div className="flex-shrink-0 px-3 pt-3 pb-2 space-y-2">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <span className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider">Filters</span>
            {totalActive > 0 && (
              <span className="text-[9px] px-1.5 py-0.5 rounded-full bg-accent-wash text-accent font-medium">
                {totalActive} active
              </span>
            )}
          </div>
          <span className="text-[9px] text-slate-600">
            {FILTER_CATEGORIES.reduce((sum, c) => sum + c.filters.length, 0)} filters
          </span>
        </div>

        <div className="relative">
          <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-600" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search filters..."
            className="w-full h-7 pl-7 pr-3 text-[10px] rounded-md bg-surface-1 border border-hairline text-slate-300 placeholder:text-slate-600 focus:outline-none focus:border-accent-dim transition-colors"
          />
        </div>
      </div>

      {/* Category list */}
      <div className="flex-1 overflow-y-auto min-h-0 px-1.5 pb-3">
        <AppliedEffects
          layer={layer}
          onReorder={reorderLayerEffect}
          onToggle={toggleLayerEffect}
          onRemove={removeLayerEffect}
          onParam={setLayerEffectParam}
        />
        <LookPresetBar layer={layer} title="Stylise Looks" presets={STYLIZE_PRESETS} />
        <LookPresetBar layer={layer} title="Glitch" presets={GLITCH_PRESETS} />
        <LookPresetBar layer={layer} title="Light" presets={LIGHT_PRESETS} />
        <LookPresetBar layer={layer} title="Deform" presets={DEFORM_PRESETS} />
        <EffectPresetBar layer={layer} />
        {filteredCategories.map((category) => (
          <FilterCategoryAccordion
            key={category.id}
            category={category}
            expanded={searchQuery.trim() ? true : expandedCategories.has(category.id)}
            onToggle={() => toggleCategory(category.id)}
            getFilterValue={getFilterValue}
            onFilterChange={handleFilterChange}
            onResetFilter={handleResetFilter}
          />
        ))}

        {filteredCategories.length === 0 && (
          <div className="flex flex-col items-center justify-center py-8 text-slate-600">
            <Search size={20} className="mb-2 opacity-50" />
            <span className="text-[10px]">No filters match "{searchQuery}"</span>
          </div>
        )}
      </div>
    </div>
  );
}

// The "Manage Effects" surface: the layer's ordered effect stack with per-effect
// enable/reorder/remove. Only stack effects (not the 5 legacy filters or the
// blur/glow wire effects) live in layer.effects, so this lists exactly them.
function AppliedEffects({
  layer,
  onReorder,
  onToggle,
  onRemove,
  onParam,
}: {
  layer: FilterableLayer;
  onReorder: (layerId: string, type: number, direction: 'up' | 'down') => void;
  onToggle: (layerId: string, type: number) => void;
  onRemove: (layerId: string, type: number) => void;
  onParam: (layerId: string, type: number, paramIndex: number, value: number, defaults?: number[]) => void;
}) {
  const [openType, setOpenType] = useState<number | null>(null);
  const setLayerEffects = useEditorStore((s) => s.setLayerEffects);
  const effects = layer.effects ?? [];
  if (effects.length === 0) return null;
  // B91: a colour triple changes in ONE undo step (the whole stack with that effect's three params replaced).
  const setColor = (type: number, first: number, rgb: [number, number, number], defaults: number[]) => {
    const next: LayerEffect[] = effects.map((e) => {
      if (e.type !== type) return e;
      const params = e.params.slice();
      while (params.length < first + 3) params.push(defaults[params.length] ?? 0);
      params[first] = rgb[0]; params[first + 1] = rgb[1]; params[first + 2] = rgb[2];
      return { ...e, params };
    });
    setLayerEffects(layer.id, next);
  };

  return (
    <div className="mb-2 mx-1 rounded-md border border-hairline bg-[#0a1524] overflow-hidden">
      <div className="flex items-center gap-1.5 px-2.5 py-1.5 border-b border-hairline">
        <Layers size={11} className="text-accent" />
        <span className="text-[10px] font-semibold text-slate-300 uppercase tracking-wider flex-1">Applied Effects</span>
        <span className="text-[9px] text-slate-600">{effects.length} · render order</span>
      </div>
      <div className="py-0.5">
        {effects.map((e, i) => {
          const def = getEffectDefByType(e.type);
          const label = def ? (EFFECT_ID_TO_LABEL[def.id] ?? def.id) : `Effect #${e.type}`;
          const enabled = e.enabled !== false;
          return (
            <Fragment key={e.type}>
            <div className="flex items-center gap-1 px-2 py-[3px] hover:bg-white/[0.02] group/eff">
              <button
                onClick={() => onToggle(layer.id, e.type)}
                className={`flex-shrink-0 transition-colors ${enabled ? 'text-accent hover:text-accent-hover' : 'text-slate-600 hover:text-slate-400'}`}
                title={enabled ? 'Disable effect' : 'Enable effect'}
              >
                {enabled ? <Eye size={11} /> : <EyeOff size={11} />}
              </button>
              <span className={`text-[10px] flex-1 truncate ${enabled ? 'text-slate-300' : 'text-slate-600 line-through'}`} title={label}>
                {label}
              </span>
              {def?.params && (
                <button
                  onClick={() => setOpenType(openType === e.type ? null : e.type)}
                  className={`flex-shrink-0 ${openType === e.type ? 'text-accent' : 'text-slate-600 hover:text-slate-300'}`}
                  title="Edit parameters"
                >
                  <SlidersHorizontal size={11} />
                </button>
              )}
              <button
                onClick={() => onReorder(layer.id, e.type, 'up')}
                disabled={i === 0}
                className="flex-shrink-0 text-slate-600 hover:text-slate-300 disabled:opacity-20 disabled:hover:text-slate-600"
                title="Move up (renders earlier)"
              >
                <ChevronUp size={11} />
              </button>
              <button
                onClick={() => onReorder(layer.id, e.type, 'down')}
                disabled={i === effects.length - 1}
                className="flex-shrink-0 text-slate-600 hover:text-slate-300 disabled:opacity-20 disabled:hover:text-slate-600"
                title="Move down (renders later)"
              >
                <ChevronDown size={11} />
              </button>
              <button
                onClick={() => onRemove(layer.id, e.type)}
                className="flex-shrink-0 text-slate-600 hover:text-red-400 opacity-0 group-hover/eff:opacity-100 transition-opacity"
                title="Remove effect"
              >
                <X size={11} />
              </button>
            </div>
            {def?.params && openType === e.type && (
              <EffectParamEditor
                effect={e}
                defaults={def.defaults}
                params={def.params}
                onParam={(i, v) => onParam(layer.id, e.type, i, v, def.defaults)}
                onColor={(i, rgb) => setColor(e.type, i, rgb, def.defaults)}
              />
            )}
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}

const toHex = (r: number, g: number, b: number) =>
  '#' + [r, g, b].map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join('');

/** B91: every param of a multi-param effect (shockwave centre / radius, split-tone colours, grain size...).
 *  A param flagged `color` starts an RGB triple shown as one colour picker. Keyframe a param from the
 *  timeline / agent with the path "effect.<type>.<paramIndex>". */
function EffectParamEditor({
  effect, defaults, params, onParam, onColor,
}: {
  effect: LayerEffect;
  defaults: number[];
  params: EffectParamMeta[];
  onParam: (index: number, value: number) => void;
  onColor: (first: number, rgb: [number, number, number]) => void;
}) {
  const val = (i: number) => effect.params[i] ?? defaults[i] ?? 0;
  const rows: JSX.Element[] = [];
  for (let i = 0; i < params.length; i++) {
    const m = params[i];
    if (m.color) {
      const first = i;
      rows.push(
        <label key={i} className="flex items-center gap-2 text-[9px] text-slate-400">
          <span className="w-20 truncate">{m.name}</span>
          <input
            type="color"
            value={toHex(val(first), val(first + 1), val(first + 2))}
            onChange={(ev) => {
              const h = ev.target.value;
              onColor(first, [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255]);
            }}
            className="h-4 w-8 cursor-pointer rounded border border-hairline bg-transparent"
          />
          <span className="font-mono text-slate-500">{toHex(val(first), val(first + 1), val(first + 2))}</span>
        </label>,
      );
      i += 2;
      continue;
    }
    rows.push(
      <label key={i} className="flex items-center gap-2 text-[9px] text-slate-400">
        <span className="w-20 truncate" title={`effect.${effect.type}.${i}`}>{m.name}</span>
        <input
          type="range" min={m.min} max={m.max} step={m.step} value={val(i)}
          onChange={(ev) => onParam(i, Number(ev.target.value))}
          className="flex-1 accent-[#d9a521]"
        />
        <span className="w-10 text-right font-mono text-slate-500">{Number(val(i).toFixed(3))}</span>
      </label>,
    );
  }
  return <div className="space-y-1 px-3 pb-1.5 pt-0.5">{rows}</div>;
}

// Effect presets (B11a): save the current effect stack as a named, reusable preset and apply/delete
// saved ones. Presets are app-global (localStorage) so they carry across projects.
/** Built-in one-click looks (B13 stylise, B14 glitch). Each applies a curated stack of existing,
 *  rendering effects via setLayerEffects (chromatic aberration, grain, halftone, RGB split, VHS, ...). */
function LookPresetBar({ layer, title, presets }: { layer: FilterableLayer; title: string; presets: StylizePreset[] }) {
  const setLayerEffects = useEditorStore((s) => s.setLayerEffects);
  return (
    <div className="mb-2 mx-1 rounded-md border border-hairline bg-[#0a1524] px-2.5 py-1.5">
      <div className="flex items-center gap-1.5 mb-1">
        <Sparkles size={11} className="text-accent" />
        <span className="text-[10px] font-semibold text-slate-300 uppercase tracking-wider flex-1">{title}</span>
      </div>
      <div className="flex flex-wrap gap-1">
        {presets.map((p) => (
          <button
            key={p.name}
            onClick={() => setLayerEffects(layer.id, applyStylizePreset(p))}
            title={`Apply the "${p.label}" look (${p.effects.length} effects)`}
            className="rounded border border-hairline bg-surface-1 px-1.5 py-0.5 text-[9px] text-slate-300 hover:text-accent hover:border-accent/40 transition-colors"
          >
            {p.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function EffectPresetBar({ layer }: { layer: FilterableLayer }) {
  const presets = useEffectPresetStore((s) => s.presets);
  const savePreset = useEffectPresetStore((s) => s.savePreset);
  const deletePreset = useEffectPresetStore((s) => s.deletePreset);
  const setLayerEffects = useEditorStore((s) => s.setLayerEffects);
  const effects = layer.effects ?? [];

  return (
    <div className="mb-2 mx-1 rounded-md border border-hairline bg-[#0a1524] px-2.5 py-1.5">
      <div className="flex items-center gap-1.5 mb-1">
        <Bookmark size={11} className="text-accent" />
        <span className="text-[10px] font-semibold text-slate-300 uppercase tracking-wider flex-1">Effect Presets</span>
        <button
          onClick={() => { const n = window.prompt('Preset name', 'My effect stack'); if (n) savePreset(n, effects); }}
          disabled={effects.length === 0}
          className="text-[9px] px-1.5 py-0.5 rounded border border-hairline text-slate-400 hover:text-accent hover:border-accent/40 disabled:opacity-30 disabled:cursor-default"
          title={effects.length ? 'Save the current effect stack as a preset' : 'Add effects first'}
        >
          Save current
        </button>
      </div>
      {presets.length === 0 ? (
        <p className="text-[9px] text-slate-600">Save an effect stack to reuse it on any image, video or adjustment layer.</p>
      ) : (
        <div className="flex flex-wrap gap-1">
          {presets.map((p) => (
            <span key={p.id} className="inline-flex items-center gap-1 rounded border border-hairline bg-surface-1 pl-1.5 pr-1 py-0.5 text-[9px] text-slate-300">
              <button onClick={() => setLayerEffects(layer.id, p.effects)} title={`Apply "${p.name}" (${p.effects.length} effects)`} className="hover:text-accent">
                {p.name}
              </button>
              <button onClick={() => deletePreset(p.id)} title="Delete preset" className="text-slate-600 hover:text-red-400">
                <X size={9} />
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function FilterCategoryAccordion({
  category,
  expanded,
  onToggle,
  getFilterValue,
  onFilterChange,
  onResetFilter,
}: {
  category: FilterCategory;
  expanded: boolean;
  onToggle: () => void;
  getFilterValue: (filter: FilterDef) => number;
  onFilterChange: (id: string, value: number) => void;
  onResetFilter: (filter: FilterDef) => void;
}) {
  const activeCount = category.filters.filter((f) => {
    const val = getFilterValue(f);
    return val !== (f.defaultValue ?? 0);
  }).length;

  return (
    <div className="mb-0.5">
      <button
        onClick={onToggle}
        className="w-full flex items-center gap-2 px-2.5 py-[7px] rounded-md text-left transition-colors hover:bg-white/[0.03] group"
      >
        <ChevronRight
          size={12}
          className={`text-slate-500 transition-transform duration-200 ${expanded ? 'rotate-90' : ''}`}
        />
        <span className="text-[10px] font-medium text-slate-300 flex-1">{category.label}</span>
        <span className="text-[9px] text-slate-600 group-hover:text-slate-500">
          {category.filters.length}
        </span>
        {activeCount > 0 && (
          <span className="w-1.5 h-1.5 rounded-full bg-accent" />
        )}
      </button>

      {expanded && (
        <div className="pl-2 pr-1 pb-1.5 space-y-0.5 animate-in slide-in-from-top-1 duration-150">
          {category.filters.map((filter) => (
            <FilterControl
              key={filter.id}
              filter={filter}
              value={getFilterValue(filter)}
              implemented={isFilterReal(filter.id)}
              onChange={(v) => onFilterChange(filter.id, v)}
              onReset={() => onResetFilter(filter)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function FilterControl({
  filter,
  value,
  implemented = true,
  onChange,
  onReset,
}: {
  filter: FilterDef;
  value: number;
  implemented?: boolean;
  onChange: (v: number) => void;
  onReset: () => void;
}) {
  // Not yet wired to the renderer - show it locked instead of a dead slider.
  if (!implemented) {
    return (
      <div
        className="flex items-center gap-1.5 py-[3px] px-2 rounded opacity-40 cursor-not-allowed"
        title={`${filter.label} - not yet available`}
      >
        <label className="text-[10px] text-slate-500 flex-1 truncate">{filter.label}</label>
        <Lock size={9} className="text-slate-600 flex-shrink-0" />
      </div>
    );
  }

  const isActive = value !== (filter.defaultValue ?? 0);
  const isToggle = filter.type === 'toggle';
  const isFile = filter.type === 'file';
  const isSelect = filter.type === 'select';

  if (isToggle) {
    return (
      <div className="flex items-center gap-1.5 py-[3px] px-2 rounded hover:bg-white/[0.02]">
        <label className="text-[10px] text-slate-500 flex-1 cursor-pointer">{filter.label}</label>
        <button
          onClick={() => onChange(value === 1 ? 0 : 1)}
          className={`w-7 h-3.5 rounded-full relative transition-colors ${
            value === 1 ? 'bg-accent' : 'bg-surface-4'
          }`}
        >
          <div
            className={`absolute top-0.5 w-2.5 h-2.5 rounded-full bg-white transition ${
              value === 1 ? 'left-[15px]' : 'left-[2px]'
            }`}
          />
        </button>
      </div>
    );
  }

  if (isFile) {
    return (
      <div className="flex items-center gap-1.5 py-[3px] px-2 rounded hover:bg-white/[0.02]">
        <label className="text-[10px] text-slate-500 flex-1">{filter.label}</label>
        <button className="flex items-center gap-1 px-2 py-0.5 rounded text-[9px] text-slate-500 bg-surface-4 hover:bg-surface-5 transition-colors">
          <Upload size={9} />
          Load
        </button>
      </div>
    );
  }

  if (isSelect) {
    return (
      <div className="flex items-center gap-1.5 py-[3px] px-2 rounded hover:bg-white/[0.02]">
        <label className="text-[10px] text-slate-500 w-20 flex-shrink-0">{filter.label}</label>
        <select
          value={value}
          onChange={(e) => onChange(Number(e.target.value))}
          className="flex-1 h-5 text-[9px] rounded bg-surface-1 border border-hairline text-slate-400 px-1.5 focus:outline-none focus:border-accent-dim"
        >
          {filter.options?.map((opt, i) => (
            <option key={opt} value={i}>{opt}</option>
          ))}
        </select>
      </div>
    );
  }

  const min = filter.min ?? 0;
  const max = filter.max ?? 1;
  const step = filter.step ?? 0.01;
  const range = max - min;
  const pct = range > 0 ? ((value - min) / range) * 100 : 0;

  return (
    <div className="flex items-center gap-1 py-[2px] px-2 rounded hover:bg-white/[0.02] group/filter">
      <label className="text-[10px] text-slate-500 w-20 flex-shrink-0 truncate" title={filter.label}>
        {filter.label}
      </label>
      <div className="flex-1 relative h-[14px] flex items-center">
        <div className="absolute inset-x-0 h-[3px] rounded-full bg-surface-4 overflow-hidden">
          <div
            className="absolute inset-y-0 left-0 rounded-full bg-gradient-to-r from-accent to-accent transition-[width] duration-75"
            style={{ width: `${pct}%` }}
          />
        </div>
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(e) => onChange(Number(e.target.value))}
          className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
        />
        <div
          className="absolute w-2.5 h-2.5 rounded-full border border-slate-500 bg-surface-2 pointer-events-none transition-colors group-hover/filter:border-slate-400"
          style={{ left: `calc(${pct}% - 5px)` }}
        />
      </div>
      <span className={`text-[9px] font-mono w-9 text-right flex-shrink-0 ${isActive ? 'text-accent' : 'text-slate-600'}`}>
        {formatValue(value, step)}
      </span>
      {isActive && (
        <button
          onClick={onReset}
          className="opacity-0 group-hover/filter:opacity-100 text-slate-600 hover:text-slate-400 transition-opacity flex-shrink-0"
          title="Reset"
        >
          <RotateCcw size={9} />
        </button>
      )}
    </div>
  );
}

function formatValue(value: number, step: number): string {
  if (step >= 1) return Math.round(value).toString();
  if (step >= 0.1) return value.toFixed(1);
  return value.toFixed(2);
}
