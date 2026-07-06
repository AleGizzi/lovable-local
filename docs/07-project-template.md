# Project template spec (`template/`)

Every generated app starts as a copy of this scaffold — the same trick Lovable uses.
It matches what the system prompt promises the model, so keep the two in lockstep.

## Contents

```
template/
├── index.html                 # <div id="root">, title placeholder, relay script tag
├── package.json               # pinned deps below; scripts: dev, build, preview
├── package-lock.json          # committed → fast deterministic installs
├── vite.config.ts             # react-swc plugin, "@"→"./src" alias, server.host true
├── tailwind.config.ts         # shadcn preset; colors mapped to CSS vars ONLY
├── tsconfig.json              # strict; "@/*" path alias
├── components.json            # shadcn config
├── public/placeholder.svg     # generic placeholder for images (imagegen substitute)
└── src/
    ├── main.tsx               # StrictMode + QueryClientProvider + BrowserRouter
    ├── App.tsx                # <Routes>: "/" → pages/Index, "*" → pages/NotFound
    ├── index.css              # THE design system: HSL CSS vars (light+dark), base styles
    ├── lib/utils.ts           # cn()
    ├── hooks/use-toast.ts
    ├── components/ui/         # ALL shadcn/ui components pre-generated (~50 files)
    ├── components/            # (empty — model adds here)
    └── pages/
        ├── Index.tsx          # minimal branded "start prompting" hero
        └── NotFound.tsx
```

## Pinned dependencies

React 18, react-router-dom 6, @tanstack/react-query 5, tailwindcss 3 + tailwindcss-animate,
class-variance-authority, clsx, tailwind-merge, lucide-react, all @radix-ui/* needed by
shadcn, zod + react-hook-form (forms), recharts (the model will reach for charts),
sonner (toasts), date-fns. Dev: vite 5, @vitejs/plugin-react-swc, typescript 5.

Rationale: pre-installing everything the model plausibly needs makes most turns
zero-install (npm installs are the slowest, flakiest action on local machines).

## `index.css` design tokens

shadcn's standard token set (`--background`, `--foreground`, `--primary`, `--secondary`,
`--muted`, `--accent`, `--destructive`, `--border`, `--input`, `--ring`, `--card`,
`--popover`, + `--radius`), HSL values, `:root` and `.dark` blocks, plus a few Lovable-style
extras the prompt references: `--gradient-primary`, `--shadow-elegant`. All Tailwind color
config points at these vars — so "make it a dark purple theme" is a 20-line `index.css`
edit that restyles the whole app, exactly like Lovable.

## The console relay (in `index.html`)

```html
<script>
(function () {
  var q = [], ws;
  function flush() { if (ws && ws.readyState === 1 && q.length) { ws.send(JSON.stringify({ type: "preview:console", entries: q.splice(0) })); } }
  function push(level, args) { q.push({ level: level, text: args.map(String).join(" "), ts: Date.now() }); }
  ["log","warn","error","info"].forEach(function (l) {
    var orig = console[l]; console[l] = function () { push(l, [].slice.call(arguments)); orig.apply(console, arguments); };
  });
  window.addEventListener("error", function (e) { push("error", [e.message + " @ " + e.filename + ":" + e.lineno]); });
  window.addEventListener("unhandledrejection", function (e) { push("error", ["Unhandled rejection: " + e.reason]); });
  var f = window.fetch; window.fetch = function () { var a = arguments;
    return f.apply(window, a).then(function (r) { if (!r.ok) push("network", [r.status + " " + a[0]]); return r; },
      function (err) { push("network", ["FAILED " + a[0] + " " + err]); throw err; }); };
  ws = new WebSocket("ws://localhost:__ORCHESTRATOR_PORT__/ws?preview=__PROJECT_ID__");
  setInterval(flush, 1000);
})();
</script>
```

The orchestrator substitutes `__ORCHESTRATOR_PORT__`/`__PROJECT_ID__` at project-creation
time. This file is on the model's do-not-touch list (docs/03). `git rm`/`npm run build`
strips it for exported/production code (a tiny vite plugin excludes it from builds).

## Bootstrapping the template

Fastest path: `npm create vite@latest -- --template react-swc-ts`, add Tailwind, run
`npx shadcn@latest init` + `npx shadcn@latest add --all`, add router/query/toaster
boilerplate, the relay script, and commit. (This mirrors Lovable's actual scaffold, which
is publicly visible in any repo exported from Lovable — good reference: search GitHub for
`lovable-tagger` to find thousands of exported examples to compare against.)
