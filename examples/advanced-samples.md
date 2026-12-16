# 応用サンプル / Advanced samples

`csv-replace-advanced-samples.zip` を展開し、下表のフォルダを1つずつ入力に選んでください。CSVはすべて合成データです。

| フォルダ | 文字コードの設定 | CSVの本数 | 本文ルールの例 | プレビューの本文一致件数（合計） |
| --- | --- | ---: | --- | ---: |
| `sensor-utf8/` | UTF-8 | 5 | `SYNTHETIC_TEST_ONLY` → `TEST_RUN` | 50,100 |
| `sensor-cp932/` | Shift_JIS（Windows CP932） | 1 | `ﾀﾞﾐｰﾌﾟﾛｰﾌﾞ` → `試験プローブ` | 3,600 |
| `puzzle-A/` | UTF-8 | 1 | `SYNTHETIC_PUZZLE_` → `DEMO_` | 601 |
| `puzzle-B/` | UTF-8 | 3 | `SYNTHETIC_PUZZLE_` → `DEMO_` | 1,803 |

- `sensor-utf8/` には、全角文字、空欄の列、連続欠測、サンプリング時刻の揺れ、引用符内の改行を含む例があります。ファイル名の例として、ルールの対象を「ファイル名」にして `05 `（数字の後ろに半角スペース）を `05_` に置き換えると、名前の一致は1件です。
- `sensor-cp932/` では、丸数字、`㈱`、`㎜`、半角カナを試せます。
- `puzzle-A/` と `puzzle-B/` はグラフの謎解き用です。`inspection_memo` と `calibration_memo` の冒頭がヒントです。横軸は `elapsed_s`、縦軸は `sig_` で始まる系列を使います。

## English

Extract `csv-replace-advanced-samples.zip` and select one folder at a time. All CSVs are synthetic.

| Folder | Encoding setting | CSV files | Example content rule | Total expected matches |
| --- | --- | ---: | --- | ---: |
| `sensor-utf8/` | UTF-8 | 5 | `SYNTHETIC_TEST_ONLY` → `TEST_RUN` | 50,100 |
| `sensor-cp932/` | Shift_JIS (Windows CP932) | 1 | `ﾀﾞﾐｰﾌﾟﾛｰﾌﾞ` → `試験プローブ` | 3,600 |
| `puzzle-A/` | UTF-8 | 1 | `SYNTHETIC_PUZZLE_` → `DEMO_` | 601 |
| `puzzle-B/` | UTF-8 | 3 | `SYNTHETIC_PUZZLE_` → `DEMO_` | 1,803 |

The sensor logs include Japanese characters, empty columns, missing readings, irregular sample times, and multiline quoted fields. To test file-name rules, replace `05 ` (including the trailing space) with `05_` in `sensor-utf8/`. Expect one name match.

For the chart puzzles, look at the first few `inspection_memo` and `calibration_memo` cells. Use `elapsed_s` for the horizontal axis and columns starting with `sig_` for the vertical axis.

## ライセンス / License

このガイドとZIPに入っている合成CSVは、同梱の `LICENSE` に記載したMITライセンスで配布します。

This guide and the synthetic CSVs in the ZIP are provided under the MIT License included in the archive as `LICENSE`.
