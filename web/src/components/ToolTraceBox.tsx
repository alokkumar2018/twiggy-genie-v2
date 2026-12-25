import { useState } from 'react';
import { ChevronDown, ChevronRight, ShieldAlert, Wrench } from 'lucide-react';
import type { ToolTrace } from '../types';

export function ToolTraceBox({ traces, defaultOpen = false }: { traces: ToolTrace[]; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen || traces.some((t) => t.blocked_by_guardrail));
  if (!traces.length) return null;

  const blockedCount = traces.filter((t) => t.blocked_by_guardrail).length;

  return (
    <div className="tool-trace-box">
      <button type="button" className="tool-trace-toggle" onClick={() => setOpen((o) => !o)}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          {blockedCount > 0 ? <ShieldAlert size={13} color="#b91c1c" /> : <Wrench size={13} />}
          <span>
            {traces.length} MCP tool call{traces.length > 1 ? 's' : ''}
            {blockedCount > 0 ? ` · ${blockedCount} guardrail block` : ''}
          </span>
        </span>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      </button>

      {open && (
        <div className="tool-trace-list">
          {traces.map((t) => (
            <div key={t.id} className={`tool-item ${t.blocked_by_guardrail ? 'blocked' : ''}`}>
              <div className="tool-item-head">
                <span className="tool-name">{t.tool}()</span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ fontSize: 10, color: 'var(--ink-soft)' }}>{t.duration_ms}ms</span>
                  <span
                    className={`tool-status ${
                      t.ok ? 'ok' : t.blocked_by_guardrail ? 'guardrail' : 'err'
                    }`}
                  >
                    {t.ok ? 'OK' : t.blocked_by_guardrail ? 'BLOCKED' : 'ERROR'}
                  </span>
                </span>
              </div>
              <div className="tool-summary">{t.output_summary}</div>
              {Object.keys(t.input || {}).length > 0 && (
                <div className="tool-args">args: {JSON.stringify(t.input)}</div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
