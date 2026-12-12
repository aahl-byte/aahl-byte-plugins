#!/usr/bin/env python3
"""Writes one "video walkthroughs" page per notes domain, and a playlist of every video, and lists them in structure.yaml.

Usage: python3 gen-video-pages.py <notes-root> <episodes-dir> [--link <template>]
Domain n of structure.yaml (not counting the "all videos" domain this adds) owns the episode
folders named "0n-*", in name order. A page lists each finished video of its domain (narrated,
silent and MP4) with the notes pages it teaches, taken from the "## <slug>.md" headings of the
episode's coverage.md. It also adds the video button styles to the site's css/globals.css.
Re-run after any video is produced or rebuilt, then rebuild the docsify host files.

--link (default $NA_VIDEO_LINK, else file://{abspath}) is the URL each video file is linked
by: {path} becomes the file's absolute path URL-encoded, {abspath} the path as it is. For a
file viewer that takes a path, pass its URL, such as https://host/file?path={path}.
"""
import glob
import json
import os
import re
import subprocess
import sys
import urllib.parse

args = sys.argv[1:]
LINK = os.environ.get("NA_VIDEO_LINK") or "file://{abspath}"
if "--link" in args:
    at = args.index("--link")
    LINK = args[at + 1]
    del args[at:at + 2]
if len(args) != 2:
    sys.exit("usage: gen-video-pages.py <notes-root> <episodes-dir> [--link <template>]")
NOTES, EPISODES = (os.path.abspath(a) for a in args)
BUTTON_STYLES = os.path.join(os.path.dirname(os.path.abspath(__file__)), "video-buttons.css")
PLAYLIST_DOMAIN = "all videos"
MANIFEST = open(os.path.join(NOTES, "structure.yaml")).read()
PAGE_TITLES = dict(re.findall(r'slug: "([^"]+)"\s*\n\s*title: "([^"]+)"', MANIFEST))


def sections_in_manifest(manifest):
    """(domain name, folder of its first page, episode prefix) for each teaching domain, in order."""
    sections = []
    for block in re.split(r'^  - name: ', manifest, flags=re.M)[1:]:
        name = block.split("\n", 1)[0].strip().strip('"')
        if name == PLAYLIST_DOMAIN:
            continue
        first_path = re.search(r'path: "([^"]+)"', block).group(1)
        sections.append((name, os.path.dirname(first_path), f"{len(sections) + 1:02d}-"))
    return sections


def viewer_link(path):
    return LINK.replace("{path}", urllib.parse.quote(path, safe="")).replace("{abspath}", urllib.parse.quote(path))


def running_time(mp4):
    seconds = float(subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", mp4],
        capture_output=True, text=True, check=True).stdout)
    return f"{int(seconds // 60)}:{int(seconds % 60):02d}"


def covered_pages(episode_dir):
    coverage = open(os.path.join(episode_dir, "coverage.md")).read()
    return re.findall(r"^## ([a-z0-9-]+)\.md\s*$", coverage, re.M)


def episode_block(heading, episode_dir):
    script = json.load(open(os.path.join(episode_dir, "script.json")))
    files = {name: os.path.join(episode_dir, name) for name in ("video-narrated.html", "video.html", "video.mp4")}
    subtitle = (script["scenes"][0].get("elements", {}).get("subtitle") or {}).get("text")
    pages = " · ".join(f"[[{slug}|{PAGE_TITLES.get(slug, slug)}]]" for slug in covered_pages(episode_dir))
    return f"""{heading}: {subtitle or script['title']}

**{running_time(files['video.mp4'])}** long · teaches {pages}

- [▶ watch with narration]({viewer_link(files['video-narrated.html'])})
- [watch silent, captions only]({viewer_link(files['video.html'])})
- [download the MP4]({viewer_link(files['video.mp4'])})
"""


def finished_episodes(prefix):
    dirs = sorted(glob.glob(os.path.join(EPISODES, prefix + "*")))
    return [d for d in dirs if all(os.path.exists(os.path.join(d, f)) for f in ("video.mp4", "video-narrated.html", "video.html"))]


def page_text(section, episodes):
    count = "one video" if len(episodes) == 1 else f"{len(episodes)} videos"
    blocks = "\n".join(episode_block(f"## part {i}", d) for i, d in enumerate(episodes, 1))
    return f"""# video walkthroughs: {section}

This section is also taught as {count}: animated diagrams with a narrator, covering every point in the pages listed under each part. Watch before reading, to get the shape of the ideas, or after, as a review.

Each video opens in its own page. In the narrated and silent versions, the arrow keys skip between captions; the silent one also has a speed control, for watching where you can't play sound. The MP4 is the narrated video as an ordinary file, to keep or play offline.

{blocks}"""


def total_running_time(episode_dirs):
    seconds = sum(float(subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", os.path.join(d, "video.mp4")],
        capture_output=True, text=True, check=True).stdout) for d in episode_dirs)
    return f"{int(seconds // 3600)} hours {int(seconds % 3600 // 60)} minutes"


def playlist_text(sections):
    every = [d for _, _, episodes in sections for d in episodes]
    parts, number = [], 0
    for index, (section, folder, episodes) in enumerate(sections, 1):
        blocks = []
        for d in episodes:
            number += 1
            blocks.append(episode_block(f"### video {number}", d))
        parts.append(f"## section {index}: {section}\n\nThe section's own page: [[videos-{folder}|{section} video walkthroughs]]\n\n" + "\n".join(blocks))
    return f"""# the video playlist

All {len(every)} videos in the order the tutorial teaches them, {total_running_time(every)} in all. Under each video are the tutorial pages it teaches; read those after watching to go deeper, or before, to come to the video knowing the terms.

Each video opens in its own page. In the narrated and silent versions, the arrow keys skip between captions.

""" + "\n".join(parts)


def list_playlist_in_manifest(manifest):
    if 'slug: "video-playlist"' in manifest:
        return manifest
    entry = (f'domains:\n  - name: "{PLAYLIST_DOMAIN}"\n    caption: "every video walkthrough, in teaching order"\n'
             '    pages:\n      - slug: "video-playlist"\n        title: "the video playlist"\n'
             '        path: "videos/video-playlist.md"')
    return manifest.replace("domains:", entry, 1)


def list_in_manifest(manifest, section, slug, path):
    if f'slug: "{slug}"' in manifest:
        return manifest
    lines = manifest.split("\n")
    start = lines.index(f'  - name: "{section}"')
    at = next(i for i in range(start + 1, len(lines)) if lines[i].strip() == "pages:")
    indent = " " * (len(lines[at]) - len(lines[at].lstrip()) + 2)
    entry = [f'{indent}- slug: "{slug}"', f'{indent}  title: "video walkthroughs"', f'{indent}  path: "{path}"']
    return "\n".join(lines[:at + 1] + entry + lines[at + 1:])


def add_button_styles():
    stylesheet = os.path.join(NOTES, "css", "globals.css")
    styles = open(BUTTON_STYLES).read()
    marker = styles.strip().split("\n", 1)[0]
    if marker not in open(stylesheet).read():
        open(stylesheet, "a").write("\n" + styles)


def main():
    manifest_path = os.path.join(NOTES, "structure.yaml")
    manifest = MANIFEST
    finished = []
    for section, folder, prefix in sections_in_manifest(manifest):
        episodes = finished_episodes(prefix)
        finished.append((section, folder, episodes))
        if not episodes:
            print(f"{section}: no finished videos yet")
            continue
        slug, path = f"videos-{folder}", f"{folder}/videos-{folder}.md"
        open(os.path.join(NOTES, path), "w").write(page_text(section, episodes))
        manifest = list_in_manifest(manifest, section, slug, path)
        print(f"{section}: {len(episodes)} of them -> {path}")
    os.makedirs(os.path.join(NOTES, "videos"), exist_ok=True)
    open(os.path.join(NOTES, "videos", "video-playlist.md"), "w").write(playlist_text([f for f in finished if f[2]]))
    manifest = list_playlist_in_manifest(manifest)
    print("playlist -> videos/video-playlist.md")
    open(manifest_path, "w").write(manifest)
    add_button_styles()


main()
