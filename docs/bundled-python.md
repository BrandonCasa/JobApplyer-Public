# Bundled document runtime

Version 0.2.1 corrects a release packaging defect: the previous portable executable relied on an external Python environment. The old packaged smoke test set `pythonPath` to the development checkout's `.venv`, masking the missing dependency on a normal user's machine.

`Documents` now selects `<resources>/python/python.exe` when packaged and no explicit override is configured. A missing runtime fails with a reinstall message instead of falling back to arbitrary system Python. Source checkouts retain their local `.venv` detection. Both diagnostics and document rendering use Python's `-I -B` flags to exclude user-site packages and environment overrides and avoid writing bytecode into app resources. Advanced users can still configure a custom Python executable; clearing that setting restores the bundled default.

`npm run package` prepares the runtime automatically through `prepackage`. The build script installs CPython 3.12.13 privately using uv without PATH or registry registration, copies the standalone distribution to a staging directory, exports only production dependencies from the locked project, and installs hash-verified wheels into that copy. The staged interpreter must pass imports before and after relocation. Existing verified build caches are reused using a Python-version/lockfile fingerprint. Failed builds do not replace the last working runtime. Generated runtimes and retained previous build caches are ignored by Git. Original distribution and dependency license files are retained.

The app performs no first-launch Python installation, network dependency download, or system-environment modification. The portable archive contains the complete runtime. Tectonic's existing first-use TeX support download is separate from Python provisioning.

Regression coverage includes runtime selection, explicit override preservation, missing-resource errors, and source-checkout behavior. Packaged smoke and workflow tests now leave `pythonPath` blank, strip Python and uv from PATH, and inject invalid `PYTHONHOME`/`PYTHONPATH` values. The workflows compile actual resumes using the bundled interpreter, rather than an external developer environment.

The build uses uv's documented [managed Python installations](https://docs.astral.sh/uv/concepts/python-versions/) and [locked dependency export](https://docs.astral.sh/uv/reference/cli/#uv-export).
