# CSV Batch Replace

[日本語](README.md)

Replace or delete text across multiple CSV files in a folder. You can apply rules to file contents and names, preview the changes, and save the results to a new folder.

We used Codex (ChatGPT) through the ChatGPT for Academic Researchers program to implement the tool and write its documentation.

![Preview in the US English interface with three rules, four content matches, and one file name match. The input is sample.csv and the proposed output is result.csv.](docs/images/csv-replace-preview.en-US.png)

## Browser compatibility

The tool requires the [File System Access API](https://developer.chrome.com/docs/capabilities/web-apis/file-system-access), including `showDirectoryPicker()`, to read and write folders directly.

| Environment | Status |
| --- | --- |
| Chrome and Edge on Windows | Tested |
| Chrome on Ubuntu | A user confirmed that the quick-start example worked. |
| Chrome and Edge on macOS, and other Linux environments | Expected to work when the browser supports the required API. No app-level test results have been recorded. |
| Firefox and Safari | These browsers do not provide the [`showDirectoryPicker()` method](https://developer.mozilla.org/en-US/docs/Web/API/Window/showDirectoryPicker#browser_compatibility) used by this release. |
| Mobile and other environments | Untested |

See [compatibility test results](#compatibility-test-results) for the exact OS and browser versions.

## Quick start

1. Download [`csv-replace.en-US.html`](csv-replace.en-US.html) (US English) or [`csv-replace.html`](csv-replace.html) (Japanese) from GitHub Releases and open it in a compatible browser. Each HTML file contains the whole tool and runs locally without installation or a server.
2. Select an input folder and a text encoding. The tool scans CSV files directly in that folder, including names ending in `.CSV`.
3. Add a rule, choose whether it applies to the contents or file name, and enter the text to find and its replacement. Leave the replacement empty to delete matches.
4. Preview the proposed names and match counts, then choose a destination. The tool writes the CSVs to a new `csv_` folder under that destination.

If the browser prompts for access, allow reading the input folder and writing to the destination folder. You can reuse the selected destination while the same tab is open.

To try it, save [sample.csv](examples/sample.csv) to an empty folder. Use UTF-8 and apply `abc → X` followed by `Xc → Y` to the contents. Apply `sample → result` to the file name. The preview should show four content matches and one name match. The resulting `result.csv` contains `XX` and `Y` in the corresponding rows.

![Save confirmation in US English showing one file written to a new csv_ folder under sample-output.](docs/images/csv-replace-saved.en-US.png)

## Advanced samples

Download `csv-replace-advanced-samples.zip` from GitHub Releases for six synthetic sensor logs and four chart-puzzle CSVs. Extract the archive and choose one of its folders as the input. The [advanced sample guide](examples/advanced-samples.md#english) lists encodings, suggested rules, and expected match counts.

## Matching and encoding

- Matching is literal and case sensitive. Rules run in order, and the next rule receives the previous result. Content rules can change delimiters, quotes, and other parts of the CSV structure. Name rules preserve the file extension.
- The tool supports UTF-8 and Windows CP932, preserving the UTF-8 BOM when present. Use separate input folders for BOM-less UTF-8 and CP932 files. Name-only changes copy the file contents byte for byte.
- Files are processed in chunks, one at a time. Results for an Edge test with ten 500 MB files, along with test conditions and limits, are available in the [Japanese README](README.md#性能試験の記録).

## Privacy and sensitive data

When you open either distributed HTML file locally on your PC, CSV contents, file names, and replacement rules are processed entirely in the browser. The HTML makes no external requests or calls to AI services. The tool does not upload that data, store it on a server, or provide it for AI training.

- Use local input and output folders approved by your organization. Cloud-sync clients such as OneDrive may upload files from folders they synchronize. [Microsoft's guidance on file syncing](https://support.microsoft.com/en-us/onedrive/sync-your-computer-s-files-and-folders-with-onedrive)
- Browser extensions with access to local files may be able to read information shown on the page. Use an approved browser profile with only the extensions you need. [Chrome's extension permissions](https://developer.chrome.com/docs/extensions/develop/concepts/declare-permissions#allow-access)
- The original and output CSVs remain on disk, and the browser may use temporary files while saving. Successfully saved outputs remain after a cancellation or failure. Apply the same access and retention rules to the output as to the input. [Browser file-writing behavior](https://developer.mozilla.org/en-US/docs/Web/API/FileSystemFileHandle/createWritable)
- When reporting issues on GitHub, use synthetic data to reproduce the problem and keep sensitive data and real file names out of screenshots.

## Development

Use Node.js 24 to rebuild and verify both standalone HTML files or run the unit tests. US English translations are maintained in `en-US.cjs`. Node.js is only required for development.

```sh
node build-standalone.cjs
node build-standalone.cjs --check
node --test test/csv-engine.test.cjs
node test/edge-smoke.cjs --en-US
```

The [Japanese README](README.md#合成データで再現する) also documents browser tests and large-file benchmarks.

When reporting a compatibility result, record the OS and browser versions, the release number or SHA-256 of the HTML you used, and the steps you confirmed. On Ubuntu, use `grep '^PRETTY_NAME=' /etc/os-release` for the OS version and Chrome's **Help → About Google Chrome** for the browser version. Record which steps you tried, such as opening the HTML, selecting a folder, previewing, saving, and checking the output.

## Compatibility test results

| OS | Browser | Test |
| --- | --- | --- |
| Windows 11 25H2 (build 26200.10251, x86_64) | Google Chrome 158.0.8127.108 | Browser integration tests for both languages |
| Windows 11 25H2 (build 26200.10251, x86_64) | Microsoft Edge 158.0.4370.61 | Browser integration tests for both languages |
| Ubuntu 24.04.5 LTS (x86_64) | Google Chrome 159.0.8154.107 (Official Build) | User-confirmed quick start with the Japanese edition |

### Download checksums (SHA-256)

| File | SHA-256 |
| --- | --- |
| [US English `csv-replace.en-US.html`](csv-replace.en-US.html) | `22d67a3b011e5120330f72f95c8e4910b592308202fed03a3f45899a588e0ace` |
| [Japanese `csv-replace.html`](csv-replace.html) | `423d695185de139c35edf6420d55e02ece6a2ea8606286c65f4f13818336c2ef` |

## License

The software, documentation, and synthetic quick-start and advanced sample CSVs are provided under the [MIT License](LICENSE). The standalone HTML and the advanced-sample ZIP both include the license notice.
