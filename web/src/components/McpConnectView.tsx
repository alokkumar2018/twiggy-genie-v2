import { Copy } from 'lucide-react';
import { getStoredToken } from '../api';

const TOOLS = [
  { name: 'search_restaurants', desc: 'Filter open restaurants by city, cuisine, diet, price, rating, and distance-based ETA.' },
  { name: 'get_menu', desc: 'Fetch dishes for a restaurant ID with per-dish safety annotations and spice/price filters.' },
  { name: 'add_to_cart', desc: 'Add dish to cart with code-enforced allergen, diet, and closed-restaurant blocks.' },
  { name: 'view_cart', desc: 'Inspect items, subtotal, delivery fee, platform fee, GST, ETA, and total.' },
  { name: 'preview_order', desc: 'Return itemized summary and short-lived confirmation_id (5 min TTL).' },
  { name: 'place_order', desc: 'Commit order ONLY with a valid unexpired confirmation_id (+ second confirm > ₹2,000).' },
  { name: 'track_order', desc: 'Live order status & transition history for authenticated user.' },
  { name: 'cancel_order', desc: 'Cancel order while in PLACED or ACCEPTED state.' },
];

export function McpConnectView({ onToast }: { onToast: (msg: string) => void }) {
  const token = getStoredToken() ?? '<YOUR_BEARER_TOKEN>';
  const mcpUrl = `${window.location.origin}/mcp`;
  const evalUrl = `${window.location.origin}/api/eval/token`;

  const clientConfig = JSON.stringify(
    {
      mcpServers: {
        twiggy: {
          url: mcpUrl,
          headers: {
            Authorization: `Bearer ${token}`,
          },
        },
      },
    },
    null,
    2
  );

  const curlSnippet = `curl -X POST ${evalUrl} \\
  -H "Content-Type: application/json" \\
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'`;

  const copy = (label: string, text: string) => {
    void navigator.clipboard.writeText(text);
    onToast(`Copied ${label}`);
  };

  return (
    <div className="main-single" style={{ maxWidth: 940 }}>
      <div className="panel-card">
        <h3>Remote Streamable HTTP MCP Server</h3>
        <p style={{ margin: '0 0 10px', color: 'var(--ink-muted)', fontSize: 13.5 }}>
          Connect Claude Desktop, Cursor, or MCP Inspector directly to <code>{mcpUrl}</code> using your per-user Bearer token.
        </p>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn-primary" onClick={() => copy('MCP URL', mcpUrl)}>
            <Copy size={14} /> Copy /mcp URL
          </button>
          <button type="button" className="btn-secondary" onClick={() => copy('MCP Config JSON', clientConfig)}>
            <Copy size={14} /> Copy Client JSON
          </button>
        </div>
        <pre className="code-block">{clientConfig}</pre>
      </div>

      <div className="panel-card">
        <h3>Automated Test Token Endpoint</h3>
        <p style={{ margin: '0 0 8px', color: 'var(--ink-muted)', fontSize: 13.5 }}>
          Creates a fresh isolated user with the requested dietary profile and returns a Bearer token usable on <code>/mcp</code>.
        </p>
        <pre className="code-block">{curlSnippet}</pre>
      </div>

      <div className="panel-card">
        <h3>8 Exposed MCP Tools</h3>
        <div className="tools-grid">
          {TOOLS.map((t) => (
            <div key={t.name} className="tool-doc-card">
              <div className="tool-name">{t.name}</div>
              <p style={{ margin: '5px 0 0', fontSize: 12.5, color: 'var(--ink-muted)', lineHeight: 1.45 }}>{t.desc}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
