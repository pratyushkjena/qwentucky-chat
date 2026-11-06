// Runs Python (Pyodide, loaded from the jsDelivr CDN) off the main thread.
// Each chat gets its own namespace, so variables persist between run_python calls in that chat.

const PYODIDE_URL = 'https://cdn.jsdelivr.net/pyodide/v314.0.7/full/'

const BOOTSTRAP = `
import os, sys, io, ast, base64, traceback, warnings
os.environ['MPLBACKEND'] = 'AGG'
warnings.filterwarnings('ignore', message='.*non-interactive.*')
os.makedirs('/data', exist_ok=True)
os.chdir('/data')
_namespaces = {}

def _run(session, code):
    ns = _namespaces.setdefault(session, {'__name__': '__main__'})
    buf = io.StringIO()
    old = sys.stdout, sys.stderr
    sys.stdout = sys.stderr = buf
    result = error = None
    try:
        tree = ast.parse(code, '<code>', 'exec')
        last = tree.body.pop() if tree.body and isinstance(tree.body[-1], ast.Expr) else None
        exec(compile(tree, '<code>', 'exec'), ns)
        if last is not None:
            value = eval(compile(ast.Expression(last.value), '<code>', 'eval'), ns)
            if value is not None:
                result = repr(value)
    except BaseException:
        etype, evalue, tb = sys.exc_info()
        error = ''.join(traceback.format_exception(etype, evalue, tb.tb_next or tb))
    finally:
        sys.stdout, sys.stderr = old
    figures = []
    plt = sys.modules.get('matplotlib.pyplot')
    if plt is not None:
        for num in plt.get_fignums():
            out = io.BytesIO()
            plt.figure(num).savefig(out, format='png', dpi=110, bbox_inches='tight')
            figures.append(base64.b64encode(out.getvalue()).decode())
        plt.close('all')
    return buf.getvalue(), result, error, figures
`

interface PyProxyLike {
  toJs(): unknown
  destroy?(): void
}
interface Pyodide {
  runPython(code: string): unknown
  loadPackagesFromImports(code: string): Promise<unknown>
  loadPackage(names: string | string[]): Promise<unknown>
  globals: { get(name: string): (...args: unknown[]) => PyProxyLike }
  FS: { writeFile(path: string, data: string | Uint8Array): void }
}

let pyodide: Promise<Pyodide> | null = null
function getPyodide(): Promise<Pyodide> {
  pyodide ??= (async () => {
    const { loadPyodide } = await import(/* @vite-ignore */ `${PYODIDE_URL}pyodide.mjs`)
    const py: Pyodide = await loadPyodide({ indexURL: PYODIDE_URL })
    py.runPython(BOOTSTRAP)
    return py
  })()
  return pyodide
}

export interface RunRequest {
  id: number
  type: 'run' | 'warmup'
  session?: string
  code?: string
  files?: { name: string; data: string | Uint8Array }[]
}

const ctx = self as unknown as { onmessage: ((e: MessageEvent<RunRequest>) => void) | null; postMessage(m: unknown): void }

ctx.onmessage = async ({ data: req }) => {
  try {
    const py = await getPyodide()
    if (req.type === 'warmup') return ctx.postMessage({ id: req.id, ok: true })
    for (const f of req.files ?? []) py.FS.writeFile(`/data/${f.name}`, f.data)
    // Fetches numpy / pandas / matplotlib etc. on first import. pandas plots (df.plot / .hist) need
    // matplotlib without importing it, so load it whenever the code looks like it plots.
    await py.loadPackagesFromImports(req.code ?? '')
    if (/\.(plot|hist|boxplot)\b|\bplt\b/.test(req.code ?? '')) await py.loadPackage('matplotlib')
    const proxy = py.globals.get('_run')(req.session ?? 'default', req.code ?? '')
    const [stdout, result, error, figures] = proxy.toJs() as [string, string | undefined, string | undefined, string[]]
    proxy.destroy?.()
    ctx.postMessage({ id: req.id, ok: true, stdout, result, error, figures })
  } catch (e) {
    ctx.postMessage({ id: req.id, ok: false, error: String((e as Error)?.message ?? e) })
  }
}
