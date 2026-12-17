# アーカイブ文書目次

本ディレクトリは、過去のマイルストーン（基盤移行フェーズ等）で作成され、現在は参照用として保管されている過去の設計書・計画書・検証記録を保管するアーカイブ領域です。

現在の最新ロードマップ・設計・タスク仕様については、上位の `docs/` 配下の現行ドキュメントを参照してください。

---

## アーカイブ一覧

| 文書 | 当初の目的 | アーカイブ理由 |
| --- | --- | --- |
| [implementation-roadmap.md](implementation-roadmap.md) | 実装ロードマップ（全 Phase 進捗・方針） | 現行設計は `docs/architecture.md` 及び `docs/specs/` へ集約されたため |
| [implementation-tasks.md](implementation-tasks.md) | 実装タスク一覧（決定 / 実装 / 検証） | 現行タスク運用へ移行したため |
| [release-plan.md](release-plan.md) | 受信基盤から段階的リリース（v1.1.0〜v1.5.0）を定めた初期計画 | Phase 0〜19（日次・月次集計・監視・LINE Bot等）の実装・検証が `v1.1.0-stable` として完了したため |
| [test-results/2026-08-09-issue-2.md](test-results/2026-08-09-issue-2.md) | Issue #2 初期動作確認ログ | Phase 0〜6 基盤移行完了に伴いアーカイブ |
| [test-results/2026-08-10-phase-4-validation.md](test-results/2026-08-10-phase-4-validation.md) | Phase 4 通信・実機検証記録 | Phase 0〜6 基盤移行完了に伴いアーカイブ |
| [test-results/2026-08-10-phase-6-hardware-test.md](test-results/2026-08-10-phase-6-hardware-test.md) | Phase 6 ハードウェア動作確認記録 | `v1.0.0-stable` リリース完了に伴いアーカイブ |
| [test-results/2026-08-30-phase-13-18-validation.md](test-results/2026-08-30-phase-13-18-validation.md) | Phase 13〜18（v15 / 旧 `scripts/test-*.js`）検証記録 | Jest 自動テスト移行及び `RawData` 移行完了に伴いアーカイブ |
