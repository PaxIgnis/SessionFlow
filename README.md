<h1 align="center">
  <img src="docs/assets/session-flow-header.svg" alt="Session Flow" width="650" height="144" />
</h1>

**Your Firefox windows and tabs, organized in one tree.**

Session Flow is a free, open-source Firefox extension that brings your open tabs and saved sessions together in a dedicated window. Nest related pages, group windows under notes, and set work aside without keeping every tab open.

## Features

- **A tree for your browsing.** Arrange windows, tabs, notes, and separators into collapsible branches. Drag items to reorder them or nest them under another item, and select multiple items to manage them together.
- **Search.** Find tabs, windows, and notes as you type, filter the results, and jump to any item's place in the tree, even inside collapsed branches.
- **Keep tabs for later.** Save a tab or an entire window to close it in Firefox while keeping its place in the tree. Reopen it when you need it.
- **Notes and labels.** Add context beside your tabs, give windows meaningful names, and use notes to group windows by project or topic.
- **Session snapshots.** Take snapshots manually or on a schedule. Preview an earlier session and restore everything or just selected items.
- **Backups, import and export.** Back up your tree, snapshots, and settings to a file, manually or automatically to your download folder. Export snapshots as JSON, or import exports from Session Buddy, Tab Session Manager, Simple Tab Groups, OneTab, Tab Stash, and Tabs Outliner.
- **Firefox containers and tab groups.** See container identities and tab-group colors alongside your tree. Choose or create containers for tabs. Firefox group membership and tree nesting are independent.
- **Keyboard controls and settings.** Navigate the tree with the keyboard and customize shortcuts, drag-and-drop behavior, actions on child items, and startup behavior.

<table align="center">
  <tr>
    <td align="center" width="50%">
      <a href="docs/assets/session-tree.png">
        <img src="docs/assets/session-tree.png" alt="A narrow Session Flow tree showing Vue, TypeScript, and MDN pages organized into research branches" width="425" />
      </a>
      <br />
      <em>Keep your active research organized.</em>
    </td>
    <td align="center" width="50%">
      <a href="docs/assets/session-tree-saved.png">
        <img src="docs/assets/session-tree-saved.png" alt="A narrow Session Flow tree showing saved windows with Wikipedia, OpenStreetMap, Python, and Rust pages" width="425" />
      </a>
      <br />
      <em>Set work and reading aside for later.</em>
    </td>
  </tr>
</table>

<p align="center">
  <a href="docs/assets/session-snapshots.png">
    <img src="docs/assets/session-snapshots.png" alt="Snapshot history and a session preview with controls to restore the session or export it as JSON" width="850" />
  </a>
  <br />
  <em>Preview a snapshot, restore your session, or export a backup.</em>
</p>

## Installation

<p align="center">
  <a href="https://addons.mozilla.org/firefox/addon/session-flow/">
    <img src="https://blog.mozilla.org/addons/files/2020/04/get-the-addon-fx-apr-2020.svg" alt="Get the add-on for Firefox" height="60" />
  </a>
</p>

Requires **Firefox 140 or later**.

Install Session Flow from [Firefox Add-ons](https://addons.mozilla.org/en-GB/firefox/addon/session-flow/). Firefox keeps it up to date automatically.

You can also install a Mozilla-signed build from [GitHub Releases](https://github.com/PaxIgnis/SessionFlow/releases):

1. Open the latest release and download the `.xpi` file from **Assets**. The **Source code** archives are for development and cannot be installed directly.
2. In Firefox, open `about:addons`, click the gear menu, and choose **Install Add-on From File…**.
3. Select the downloaded `.xpi` file and confirm the installation and requested permissions.

Release `.xpi` files are the same signed builds published on Firefox Add-ons, so Firefox updates them automatically too. You can also [run Session Flow from source](#development).

Changes in each version are listed in the [release notes](https://github.com/PaxIgnis/SessionFlow/releases).

## Getting started

1. Browse the onboarding guide that opens after installation to learn about this extension.
2. Click the **Session Flow** toolbar button or press **F2** to open the tree. Your current windows and tabs appear automatically. If the button is hidden, open Firefox's Extensions panel and pin Session Flow to the toolbar.
3. Double-click an open tab to focus it, or a saved tab to reopen it. These are the default actions and can be changed in settings.
4. Drag an item onto the middle of another item to nest it beneath that item. Drop above or below to place it alongside the other item. Collapse branches to keep related pages together.
5. Use **Save** on a tab or window row to close it while keeping it in the tree. Use **Delete** to remove it from the tree and close it if it is open.
6. Open **Settings → Snapshots** to review snapshots, restore items, or export a backup.

Tabs have three states:

| State        | What it means                                                         |
| ------------ | --------------------------------------------------------------------- |
| **Live**     | Open in Firefox with its page loaded.                                 |
| **Unloaded** | Still open in Firefox, with its page unloaded to reduce memory usage. |
| **Saved**    | Kept in the tree and closed in Firefox until you reopen it.           |

By default, **Ctrl+F** searches the tree, **Ctrl+F2** opens settings, and **Ctrl+Alt+S** takes a snapshot. Customize these and tree actions in **Settings → Keyboard shortcuts**. Browser or operating system shortcuts may take priority.

## Running as a web app

On Windows and Linux, you can pin the session tree to the taskbar as a Firefox web app, so it opens in its own window with its own taskbar icon. Snap and macOS are not supported yet. Firefox does not let extensions set this up, so it takes a few manual steps. See the [web app guide](docs/web-app.md) for supported platforms, setup and limitations.

## Compatibility with other extensions

Session Flow listens for Firefox tab and window events and opens, closes, moves, and restores tabs and windows to manage your session tree. Other extensions that automatically manage tabs, windows, or sessions can react to the same events and make conflicting changes, causing unexpected behavior.

**Disable other add-ons that automatically manage or restore tabs and windows while using Session Flow.** This includes other session managers and tools that automatically move, close, or unload tabs. If you encounter unexpected behavior, check whether it still happens with these add-ons disabled before starting a discussion.

## Snapshots and backups

Automatic snapshots are enabled by default. In **Settings → Snapshots**, you can change the schedule, take a snapshot immediately, preview its contents, and restore selected items or the whole tree.

Older snapshots are thinned out as they age. Protected snapshots are never removed; imported snapshots and, by default, the ones you take yourself are protected. You can change the limits or turn automatic removal off in the same section; if a change would delete existing snapshots, Session Flow asks first. **Settings → Storage** shows how much space the session tree, snapshots, favicon cache, and settings use.

Snapshots are stored in your Firefox profile, so they are lost if the profile is lost or removed. To keep a copy outside the profile, open **Settings → Backup & restore**. A backup is a single JSON file containing the session tree, snapshot history, settings and, optionally, the favicon cache. When restoring, you choose which of those to bring back. A restored session tree is added below your current tree after a safety snapshot, and snapshots you already have are skipped.

Turn on **Back up automatically** in the same section to save a backup on a schedule to a folder inside your download folder. Session Flow keeps a set number of rotating files (`session-flow-backup-1.json`, `-2.json`, and so on), overwriting the oldest, and skips a scheduled backup when nothing has changed. Firefox asks for permission to manage downloads the first time. You can also use **Save as JSON** in a snapshot preview to export a single snapshot. There is no built-in cloud sync.

To move from another session manager, choose **Import snapshot**. Importing creates a snapshot for review before you restore anything; it does not immediately open tabs or change your current tree. Supported formats and conversion limits are covered in the [import and export guide](docs/importing-snapshots.md).

## Privacy and permissions

Session Flow has no analytics or tracking and does not send your browsing data to its developer. Your session tree, settings, and snapshots are stored locally in your Firefox profile, and backups are saved only where you choose on your computer.

Website icons may be fetched from the sites that provide them. Fetching missing icons and refreshing cached icons require optional website access. These requests can contact websites and their icon hosts.

Session Flow requests permissions for the features it provides:

| Permission                    | Purpose                                                                     |
| ----------------------------- | --------------------------------------------------------------------------- |
| Tabs and sessions             | Track, organize, and restore browser windows and tabs.                      |
| Containers and cookies        | Read and manage Firefox container identities for tabs.                      |
| Tab groups                    | Read and manage Firefox tab-group membership and metadata.                  |
| Menus                         | Provide context-menu actions for tree items.                                |
| Storage and unlimited storage | Keep your saved tree, settings, and favicon cache locally.                  |
| Alarms                        | Schedule automatic snapshots and maintenance.                               |
| Website access (optional)     | Fetch missing favicons or refresh cached icons.                             |
| Clipboard access (optional)   | Copy snapshot JSON or a window's URLs to the clipboard when you request it. |
| Downloads (optional)          | Save automatic backups to a folder in your download folder.                 |

Private-window access is optional and must be allowed in Firefox. Keeping private windows in the saved tree, including them in snapshots, and caching their favicons are separate settings, all off by default. Enabling them can retain private titles, URLs, or icons after private windows close. Turning retention off does not delete existing snapshots.

## Development

Session Flow is built with **WXT, Vue 3, and TypeScript**. Install Node.js 22 or later and pnpm, then run:

```sh
git clone https://github.com/PaxIgnis/SessionFlow.git
cd SessionFlow
pnpm install
pnpm run dev
```

Useful commands:

| Command             | Purpose                                                |
| ------------------- | ------------------------------------------------------ |
| `pnpm test`         | Run unit, integration, regression, and property tests. |
| `pnpm run compile`  | Check TypeScript and Vue types.                        |
| `pnpm run test:e2e` | Build and run Firefox end-to-end tests.                |
| `pnpm run build`    | Build the Firefox extension.                           |
| `pnpm run zip`      | Create Firefox extension and source archives.          |

Build output is written to `.output/`. See the [E2E testing guide](tests/e2e/README.md) for browser-test setup and the [localization guide](docs/localization.md) for translations.

## Feedback and contributions

Start in [GitHub Discussions](https://github.com/PaxIgnis/SessionFlow/discussions) for questions, bug reports, feature ideas, and proposed contributions. Search existing discussions first, then start a new discussion if your topic has not been covered.

Please open an issue only after a maintainer has given you permission to do so. When opening an approved issue, link to the original discussion so the context stays together.

For bug reports, include your Firefox and Session Flow versions, the steps to reproduce the problem, and what you expected to happen. Remove private URLs and other sensitive details from screenshots or session exports before sharing them.

Code, documentation, and translation contributions are welcome. Run `pnpm test:all` and `pnpm run compile` before submitting code changes.

## License

[MIT](LICENSE) © PaxIgnis.
