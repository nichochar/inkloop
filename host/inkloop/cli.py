"""inkloop command line.

    inkloop push <plan.md> [--out PATH] [--title TITLE] [--upload]
    inkloop render <pdf> <mark> [--out DIR] [--source MD] [--verdict V] [--note TEXT]
    inkloop watch [--local-root DIR] [--once]
    inkloop auth [--dry-run] [--force] [--secrets-file PATH] [--app-key KEY]
    inkloop deliver <review_dir>
    inkloop serve [--host 127.0.0.1] [--port 8080]
"""

from __future__ import annotations

import argparse
import json
import logging
import shutil
import sys
from pathlib import Path

from . import __version__
from .config import load_config
from .dropbox_io import CredentialsNotConfigured, TransportError, make_transport
from .markrender import MarkParseError


def _cfg(args, **extra):
    return load_config(getattr(args, "config", None), **extra)


def cmd_push(args) -> int:
    from .state import State
    from .typeset import TypesetError, typeset

    cfg = _cfg(args)
    md = Path(args.plan)
    if not md.is_file():
        print(f"error: {md} not found", file=sys.stderr)
        return 2
    try:
        res = typeset(md, cfg, out=Path(args.out) if args.out else None, title=args.title,
                      doc_id=args.doc_id, revision=args.revision)
    except TypesetError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    # Keep a local copy of the source next to the plans (archived to /Inkloop/sources on upload).
    src_copy = cfg.home / "sources" / f"{res.doc_id}.md"
    src_copy.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(md, src_copy)
    try:
        st = State(cfg.state_db)
        st.upsert_doc(res.doc_id, revision=res.revision, title=res.title,
                      pdf_name=res.pdf_path.name, local_pdf=str(res.pdf_path.resolve()),
                      source_sha=res.source_sha256, page_count=res.page_count)
        st.close()
    except Exception as exc:  # noqa: BLE001 - state is a convenience for push
        print(f"warning: could not record doc in state db: {exc}", file=sys.stderr)
    print(json.dumps({"pdf": str(res.pdf_path), "doc_id": res.doc_id, "title": res.title,
                      "pages": res.page_count, "uploaded": False}, indent=2))
    if args.upload:
        return _upload_plan(cfg, res, md)
    return 0


def _upload_plan(cfg, res, md: Path) -> int:
    """Upload hook. Errors clearly when Dropbox credentials aren't configured."""
    try:
        t = make_transport(cfg)
        dest = f"{cfg.plans_path.rstrip('/')}/{res.pdf_path.name}"
        t.upload(dest, res.pdf_path.read_bytes())  # never overwrites a delivered PDF
        t.upload(f"{cfg.sources_path.rstrip('/')}/{res.doc_id}.md", md.read_bytes())
    except CredentialsNotConfigured as exc:
        print(f"upload skipped: {exc}", file=sys.stderr)
        return 3
    except TransportError as exc:
        print(f"upload failed: {exc}", file=sys.stderr)
        return 1
    print(f"uploaded to {dest}")
    return 0


def cmd_render(args) -> int:
    from .outbox import build_review

    cfg = _cfg(args)
    try:
        outcome = build_review(
            Path(args.pdf), Path(args.mark),
            outbox_root=None if args.out else cfg.outbox_dir,
            review_dir=Path(args.out) if args.out else None,
            source_md=Path(args.source) if args.source else None,
            verdict=args.verdict, note=args.note, all_pages=args.all_pages or cfg.all_pages,
            ocr_command=cfg.ocr_command,
            margins_pt=(cfg.margin_left_pt, cfg.margin_right_pt),
        )
    except MarkParseError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    if outcome.status == "no_marks":
        print(f"no marks: {outcome.reason}")
        return 0
    print(json.dumps({"review_dir": str(outcome.review_dir), "review_id": outcome.review_id,
                      "marks": len(outcome.regions)}, indent=2))
    return 0


def cmd_watch(args) -> int:
    from .state import State
    from .watcher import Watcher

    extra = {}
    if args.local_root:
        extra.update(transport="local", local_root=args.local_root)
    if args.debounce is not None:
        extra["debounce_seconds"] = args.debounce
    cfg = _cfg(args, **extra)
    try:
        t = make_transport(cfg)
        w = Watcher(t, State(cfg.state_db), cfg)
        if args.once:
            results = w.tick(flush=True)  # one shot: skip the debounce quiet period
            print(json.dumps({"pending": [p.path for p in w.pending.values()],
                              "processed": results}, indent=2))
            return 0
        w.run_forever()
    except CredentialsNotConfigured as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 3
    except TransportError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        return 0
    return 0


def cmd_auth(args) -> int:
    from .auth import run_auth

    return run_auth(_cfg(args), dry_run=args.dry_run, force=args.force,
                    secrets_file=args.secrets_file, app_key=args.app_key)


def cmd_deliver(args) -> int:
    """(Re)send a review dir's bundle to the configured webhook."""
    from . import webhook

    cfg = _cfg(args)
    review_dir = Path(args.review_dir)
    if not (review_dir / "manifest.json").is_file():
        print(f"error: {review_dir}/manifest.json not found", file=sys.stderr)
        return 2
    s = webhook.resolve_settings(cfg)
    if not s.url:
        print("no webhook URL configured (webhook_url / INKLOOP_WEBHOOK_URL): outbox-only, "
              "nothing sent")
        return 0
    res = webhook.deliver_review(review_dir, s.url, s.secret)
    print(json.dumps({"ok": res.ok, "attempts": res.attempts, "status_code": res.status_code,
                      "error": res.error, "idempotency_key": res.idempotency_key,
                      "signed": bool(s.secret)}, indent=2))
    return 0 if res.ok else 1


def cmd_serve(args) -> int:
    """HTTP front for the render Container: POST /typeset, POST /render (see serve.py)."""
    from .serve import serve

    if not args.verbose:
        logging.getLogger("inkloop.serve").setLevel(logging.INFO)
    try:
        serve(args.host, args.port)
    except KeyboardInterrupt:
        return 0
    return 0


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="inkloop", description=__doc__.split("\n\n")[0])
    p.add_argument("--version", action="version", version=f"inkloop {__version__}")
    p.add_argument("--config", help="config TOML (default ~/.config/inkloop/config.toml)")
    p.add_argument("-v", "--verbose", action="store_true")
    sub = p.add_subparsers(dest="cmd", required=True)

    sp = sub.add_parser("push", help="typeset a markdown plan to a Manta 3:4 PDF")
    sp.add_argument("plan")
    sp.add_argument("--out", help="output PDF path (default ~/inkloop/plans/<date>--<slug>--<id>.pdf)")
    sp.add_argument("--title", help="override the plan title")
    sp.add_argument("--doc-id", help="reuse a 6-hex doc id (default: derived from source + time)")
    sp.add_argument("--revision", type=int, default=1)
    sp.add_argument("--upload", action="store_true",
                    help="also upload to Dropbox Plans/ (requires configured credentials)")
    sp.set_defaults(func=cmd_push)

    sr = sub.add_parser("render", help="render a .pdf.mark over its PDF into a review dir")
    sr.add_argument("pdf")
    sr.add_argument("mark")
    sr.add_argument("--out", help="review directory to create (default: outbox/<doc>/<review_id>)")
    sr.add_argument("--source", help="plan markdown to include as source.md")
    sr.add_argument("--verdict", choices=["approve", "revise", "comment"])
    sr.add_argument("--note")
    sr.add_argument("--all-pages", action="store_true")
    sr.set_defaults(func=cmd_render)

    sw = sub.add_parser("watch", help="watch for .mark changes and write reviews")
    sw.add_argument("--local-root", help="use LocalFolderTransport rooted here (no Dropbox)")
    sw.add_argument("--debounce", type=float, help="quiet period in seconds (default 90)")
    sw.add_argument("--once", action="store_true", help="run one non-blocking iteration, processing pending marks immediately")
    sw.set_defaults(func=cmd_watch)

    sa = sub.add_parser("auth", help="authorize Dropbox (OAuth PKCE, paste-the-code; no app secret)")
    sa.add_argument("--dry-run", action="store_true",
                    help="print the App Console checklist and an example URL; write nothing")
    sa.add_argument("--force", action="store_true", help="replace existing credentials")
    sa.add_argument("--secrets-file", metavar="PATH", default=None,
                    help="write credentials here instead of the configured dropbox_secrets_file "
                         "(use for a second app, e.g. the Cloudflare one; the box file is untouched)")
    sa.add_argument("--app-key", metavar="KEY", default=None,
                    help="Dropbox app key for this run only; wins over config/env")
    sa.set_defaults(func=cmd_auth)

    sd = sub.add_parser("deliver", help="POST a review dir's bundle to the configured webhook")
    sd.add_argument("review_dir")
    sd.set_defaults(func=cmd_deliver)

    sv = sub.add_parser("serve", help="HTTP /typeset and /render for the Cloudflare Container")
    sv.add_argument("--host", default="127.0.0.1",
                    help="bind address (default 127.0.0.1; the Container uses 0.0.0.0)")
    sv.add_argument("--port", type=int, default=8080)
    sv.set_defaults(func=cmd_serve)
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    logging.basicConfig(level=logging.INFO if args.verbose else logging.WARNING,
                        format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
