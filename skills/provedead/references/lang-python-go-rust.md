# Python, Go & Rust Triage Reference

Use locally installed tools first; never download unpinned packages automatically.

---

## Python

### Local Analyzers
- **Imports, locals & unreachable code:** `ruff check` (local venv) or `flake8`.
- **Dead functions/classes/files:** `vulture --min-confidence 80` (if installed locally).
- **Type checks:** `mypy` or `pyright` (if configured).
- **Verify command:** e.g. `pytest` (pass `--clean __pycache__,build` only if untracked).

### Common False Positives (Keep)
- **Dynamic imports & registries:** `importlib.import_module(...)`, `__import__(...)`, plugin entry points in `pyproject.toml` (`[project.entry-points]`).
- **Framework decorators & hooks:** FastAPI/Flask routes, Django views/models/admin/signals/management commands, Celery tasks, Pydantic `@field_validator` / `@model_validator`, SQLAlchemy event listeners.
- **Public package exports:** Symbols listed in `__all__` or re-exported in `__init__.py`.
- **Test fixtures & hooks:** `conftest.py` and pytest fixtures (already protected by harness).
- **Side-effectful unused assignments:** `created = save_user(email)` → drop `created =`, keep `save_user(email)`.

---

## Go

### Local Analyzers
- **Compiler & vet:** `go vet ./...` and `go test ./...`.
- **Dead code reachability:** `deadcode ./...` (`golang.org/x/tools/cmd/deadcode`, if installed locally) or `staticcheck ./...`.

### Common False Positives (Keep)
- **Side-effect blank imports:** `import _ "github.com/lib/pq"` or `import _ "net/http/pprof"` (triggers package `init()`).
- **Build-tag / OS-specific files:** `*_linux.go`, `*_windows.go`, `//go:build` files that look unused on the host OS.
- **Reflection, RPC & struct tags:** Methods invoked via `reflect.Value.MethodByName`, `net/rpc`, `html/template` / `text/template`, or `json`/`yaml`/`sql` marshaling.
- **Exported library APIs:** Capitalized symbols in packages imported by external consumers (not under `internal/`).
- **Embedded assets:** Files referenced by `//go:embed`.

---

## Rust

### Local Analyzers
- **Compiler warnings & lints:** `cargo check --all-targets` and `cargo clippy --all-targets` (Rust natively tracks `dead_code` and `unused_imports`).
- **Verify command:** `cargo test` (avoid `--clean target` unless you want a full cold recompile).

### Common False Positives (Keep)
- **Feature-gated items:** Functions/modules only used under `--features <name>` or `--all-features`. Check `Cargo.toml` `[features]` before deleting code flagged under default features!
- **Platform/target-gated items:** Items behind `#[cfg(unix)]`, `#[cfg(windows)]`, `#[cfg(target_arch = "...")]`.
- **FFI & serialization contracts:** `#[no_mangle]`, `extern "C"`, `#[wasm_bindgen]`, `#[derive(Serialize, Deserialize)]` fields used for wire compatibility.
- **Public crate API:** `pub` items re-exported from `src/lib.rs` (zero internal callers is normal for libraries).
