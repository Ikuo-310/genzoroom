# GenzoRoom Deployment Guide

English | [日本語](deployment.ja.md)

This guide explains how to deploy GenzoRoom using the official Docker image published on GitHub Container Registry (GHCR).

GenzoRoom runs as a single container and can be deployed using Docker Compose.

This Docker edition uses the existing JPEG WebGPU / CPU development pipeline. RAW development is not supported, and LightCraft Native is not required to build or run the container. The Windows Desktop build is a separate development and validation target with its own database; this guide does not describe a general Windows installer or shared editing data between platforms.

## Upgrading to v0.5.0

**Before updating:** wait for the Export Queue to become idle and save edits. Back up the persistent storage with the container stopped (see [Updates and Backups](#updates-and-backups)). Replace the previous Compose file with the matching v0.5.0 release file, and set `GENZOROOM_ALLOWED_CIDRS` in `.env` or Portainer's environment variables. This setting is mandatory in v0.5.0; the container will not start with a missing, empty or invalid value.

The SQLite database is migrated to schema v10 when opened by the updated Backend. Keep your existing storage parent and Immich URL/user so the same profile is selected. Downgrading to a build that does not support v10 requires restoring the pre-upgrade backup. No changes to Immich originals are required for the upgrade.

## Requirements

- Docker Engine and Docker Compose v2
- A Linux amd64 (x86-64) Docker host
- An Immich server accessible from the GenzoRoom container
- An Immich API key with the required permissions
- A web browser to access GenzoRoom

Arm64 environments are not currently tested or supported.

## Immich API Key

Sign in to Immich and navigate to **Account Settings → API Keys** to create a dedicated API key for GenzoRoom.

Enable the following permissions when creating the key.

| Permission | Purpose |
| --- | --- |
| `user.read` | Verify the authenticated connection |
| `asset.read` | Retrieve photo metadata |
| `asset.view` | Display thumbnails and previews |
| `asset.download` | Download original JPEG files |
| `asset.upload` | Upload developed JPEG files |
| `asset.delete` | Move explicitly confirmed assets to Trash |
| `album.read` | Browse albums and retrieve current membership for Export and Stack management |
| `albumAsset.create` | Add exported JPEG files, Stack COVERs and released photos to Albums |
| `albumAsset.delete` | Remove ordinary non-COVER Album membership after Stack success |
| `tag.read` | Retrieve tag information |
| `tag.create` | Create the GenzoRoom tag |
| `tag.asset` | Apply and repair asset tags |
| `stack.read` | Retrieve Stack information |
| `stack.create` | Create Stacks |
| `stack.update` | Update Stacks |
| `stack.delete` | Remove or dissolve Stacks |

The `server.about` permission is optional. When enabled, GenzoRoom can display Immich version information in Settings and related diagnostics.

When exporting an Asset that belongs to Albums, GenzoRoom looks up those Albums and adds the developed JPEG to each one before creating or updating its Stack. This keeps the Album's visible Stack COVER in the Album after Reload. Assets with no Album membership follow the existing Export flow. If even one Album addition fails, Export stops before stacking; the uploaded JPEG and any successful earlier Album additions may remain for a later Retry. The Retry reuses the same Export timestamp when the saved edits are unchanged to avoid creating another output Asset.

Album membership lookup needs `album.read`. Adding the JPEG needs `albumAsset.create`; `album.create` does not grant this operation. The configured Immich user must own each source Album or have Editor access. A failed membership lookup stops before upload. A missing `albumAsset.create` permission or insufficient Album access makes the addition fail and stops Export before Stack creation.

### Stack Album normalization

Stack management requires `album.read`, `albumAsset.create`, and `albumAsset.delete`. It reads all related members' current Album memberships and adds their union to the final COVER before writing the Stack. After success it removes ordinary non-COVER members from those Albums. Ordinary departures retain the source Stack's Albums; dissolution expands membership to every released photo. Trash reservations keep membership and use the existing normal-trash checks. Non-Album operations issue no Album writes.

Lookup or pre-add failure stops the affected Stack write. Post-write Album failure is logged without reversing Stack success; duplicates or incomplete expansion can remain. Later Stack operations read current membership again. No Album history, DB mirror, post-send Undo or restart recovery is added. Only Albums visible to the configured user can be synchronized. Owners can remove Album assets; Editors can remove only assets they are permitted to share. No new `album.update` or `album.delete` permission is required.

The Immich v3.3.3 native Album screen may not show a Stack icon for the exported photo even when the Album membership and Stack are correct. GenzoRoom does not change this Immich display behavior.

GenzoRoom uses Immich's regular Trash mechanism when moving assets to Trash. RAW photos may also be explicitly reserved and confirmed for normal Trash during Stack editing, subject to the same protections as other formats. Current COVERs and added non-members cannot be reserved. GenzoRoom does not permanently delete photos.

## Environment Variables

| Variable | Description |
| --- | --- |
| `IMMICH_URL` | Immich URL accessible from the GenzoRoom container |
| `IMMICH_API_KEY` | Dedicated Immich API key for GenzoRoom |
| `GENZOROOM_PERSIST_ROOT` | Host directory for persistent application data |
| `GENZOROOM_IMAGE_TAG` | Docker image tag; normally `latest` |
| `GENZOROOM_ALLOWED_CIDRS` | Required comma-separated source networks for nginx |
| `GENZOROOM_PORT` | Published host port; defaults to `3190` |

Example:

```env
GENZOROOM_IMAGE_TAG=latest
GENZOROOM_PORT=3190
# Documentation ranges only. Replace before use.
GENZOROOM_ALLOWED_CIDRS=192.0.2.0/24,2001:db8::/64
GENZOROOM_PERSIST_ROOT=/path/to/genzoroom

IMMICH_URL=http://immich-server:2283
IMMICH_API_KEY=your-immich-api-key
```

## Trusted client networks

Docker serves one Immich account with no application login. Anyone admitted can view photos and perform operations with the configured key. Limit access to trusted devices, including on shared LANs. Use a single host prefix (`/32` for IPv4 or `/128` for IPv6) where possible. Use network addresses with explicit decimal prefix lengths for subnets. Omit spaces in `.env`. Unset or empty values prevent startup. Invalid entries, host bits in a network, IPv4-mapped IPv6 addresses and ranges covering a whole address family (including `0.0.0.0/0` or `::/0`) are rejected. Compose checks presence and the container validates the list at startup.

nginx checks its immediate peer on every route. Docker NAT or a reverse proxy may replace the client address. Forwarding headers do not change access. If multiple clients share that peer, allowing it admits them all. Restrict access at the upstream firewall or proxy before allowing the gateway. For external access, require authentication and TLS at a trusted proxy and block direct access to the published port. Keep internal Docker networks private.

1. Use matching Compose files and an image with CIDR support. Older images may ignore the variable. For development, build the updated frontend once with `docker compose -f docker-compose.yml build frontend`.
2. After changing `.env`, recreate the service with `docker compose -f compose.release.yml up -d --force-recreate genzoroom` or `docker compose -f docker-compose.yml up -d --force-recreate frontend`. Keep any existing network override in the command. A restart alone does not reload environment variables. Wait for pending exports before recreating the distribution container.
3. Test `curl -i http://<host>:3190/api/health` and `/` from an allowed device and a blocked device. Expect 200 and 403 respectively when reaching nginx. Compare the peer address in `docker compose -f compose.release.yml logs genzoroom` (development service `frontend`). If both appear under the same address, enforce separation upstream before opening access.

## Persistent Storage

GenzoRoom stores editing recipes, History, the Export Queue, and export processing state in SQLite.

The database and thumbnail cache are isolated under a profile derived from the normalized Immich URL and Immich user UUID:

```text
/genzoroom/profiles/<profileId>/data/genzoroom.db
/genzoroom/profiles/<profileId>/cache/thumbnails/
```

Bind mount a host directory to `/genzoroom`:

```yaml
volumes:
  - type: bind
    source: ${GENZOROOM_PERSIST_ROOT}
    target: /genzoroom
    bind:
      create_host_path: false
```

Create the host directory before deployment and ensure that UID/GID `10001:10001`, used by the GenzoRoom container, has write access.

For a new installation, GenzoRoom creates the profile directories, database and cache. The Immich API key is not part of the profile identity, so rotating the key for the same server and user keeps the same data.

When updating from v0.3.0 or earlier, keep the existing `/genzoroom` bind mount and port settings. v0.4.0 starts using the new profile-specific paths. Existing Recipes, History, receipts, Export Queue and exclusions are not migrated and remain in the old paths. They are not automatically deleted. The old thumbnail cache format is incompatible and is regenerated as needed. Immich originals, exported JPEGs, Stacks and Albums are unaffected. Changing the Immich URL or user selects a different profile and its separate editing data.

Do not run multiple GenzoRoom containers against the same database.

## Connecting to Immich

Set `IMMICH_URL` to an Immich server URL reachable from inside the GenzoRoom container.

Depending on your environment, this may be a LAN address, an HTTPS URL, or a service name on a shared Docker network.

If accessing Immich through an existing Docker network, attach the GenzoRoom container to that network as needed.

## Deployment with Docker Compose

### Install the GHCR distribution without cloning source

### 1. Prepare the Configuration

Download the following files from the repository:

- [compose.release.yml](../compose.release.yml)
- [.env.example](../.env.example)

Copy `.env.example` to `.env` and configure the Immich connection, image tag, persistent storage path and required `GENZOROOM_ALLOWED_CIDRS`. In Portainer, enter the comma-separated CIDR value directly in the environment variable field, without surrounding quotes. Use the Compose file from the selected release.

Create the persistent storage directory and configure its permissions before starting the container.

### 2. Start the Container

Run the following commands from the directory containing the configuration files:

```sh
docker compose -f compose.release.yml config --quiet
docker compose -f compose.release.yml pull
docker compose -f compose.release.yml up -d
```

### 3. Open GenzoRoom

With the default port configuration, open:

```text
http://<host-ip>:3190
```

If you changed the published port, use that port instead.

Check the Backend and Immich connection status in GenzoRoom Settings.

## Updates and Backups

GenzoRoom stores editing recipes, Export Queue entries, and related persistent data in the configured storage directory.

Before updating, ensure that active export operations have finished and that any editing changes have been saved.

**To back up GenzoRoom, stop the container and copy the entire host directory specified by `GENZOROOM_PERSIST_ROOT`.** Alternatively, back up the complete `profiles/<profileId>/data/` directory of every profile you need to retain, preserving the profile directory names. For older installations, keep any legacy data directories as well.

SQLite uses WAL mode, so include any associated WAL/SHM files rather than copying only `genzoroom.db`. Thumbnail caches are regenerable.

Continue using the same persistent storage directory when updating. Recreating the container does not remove the saved editing data as long as the host storage is preserved.

After migration to schema v10, do not start an older build that does not support it against the migrated database. Stop the container and restore the complete pre-upgrade profile data at the original path before rolling back. There is no downgrade migration.

## Verifying the Deployment

After installation, confirm the following:

1. The GenzoRoom interface loads.
2. The Backend and Immich connection statuses are healthy.
3. Immich photos and thumbnails appear in the Gallery.
4. A JPEG photo can be opened and edited in Develop.
5. Saved editing changes are restored when reopening the photo.
6. An allowed client can reach the interface and `/api/health`; a disallowed client receives HTTP 403 when it reaches nginx. See [Trusted client networks](#trusted-client-networks).

The following endpoints can also be used for connection checks:

```text
http://<host-ip>:3190/api/health
http://<host-ip>:3190/api/immich/status
```

## Troubleshooting

### GenzoRoom Does Not Start or Returns HTTP 403

Check `GENZOROOM_ALLOWED_CIDRS` in the matching Compose configuration and container logs. If the value is valid but access is denied, check the actual peer address visible to nginx. Do not allow an entire address family or blindly allow a shared NAT/proxy address. Recreate the container after changing environment variables.

### Cannot Connect to Immich

Verify that `IMMICH_URL` is reachable from inside the GenzoRoom container.

Also check `IMMICH_API_KEY`, its required permissions, and your Docker network configuration.

### Photos Are Not Displayed

If Immich is connected but photos are missing, verify the `asset.read`, `asset.view`, and related API permissions.

For issues with Stack Management or Export, check the corresponding `stack.*`, `asset.upload`, and `tag.*` permissions.

### Database Is Unavailable

Check the `GENZOROOM_PERSIST_ROOT` path, bind mount configuration, and directory permissions for UID/GID `10001:10001`.

For an existing installation, verify that GenzoRoom is using the intended `/genzoroom/profiles/<profileId>/data/genzoroom.db` file. A changed Immich URL or user selects a different profile.

### WebGPU Is Unavailable

WebGPU requires compatible GPU hardware, drivers, a supported browser, and a secure context.

It is normally available over HTTPS or localhost. Some browsers may allow WebGPU over LAN HTTP connections using developer settings.

GenzoRoom can also perform editing using CPU rendering when WebGPU is unavailable.

## Stopping and Removing GenzoRoom

To stop and remove the container:

```sh
docker compose -f compose.release.yml down
```

Data stored in the bind-mounted host directory is preserved.

To remove editing history, Export Queue entries, and other persistent data, back up anything you need and then separately delete the host storage directory.

---

For an overview of GenzoRoom's features, see the [README](../README.md).
