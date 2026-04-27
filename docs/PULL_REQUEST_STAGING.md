# Prepare staging environment and QA workflow

## Summary

Prepares Roomix for a professional QA/staging workflow using the existing architecture.

This PR adds:

- Dockerfile for the current Express + Vite production build.
- Docker Compose staging configuration.
- GitHub Actions workflow for validation and SSH deploy from the `staging` branch.
- Staging deployment documentation.
- QA instructions for Marina.
- GitHub Issue bug report template.
- Safer `.env.example`, `.dockerignore` and `.gitignore`.
- Runtime support for `API_PORT`/`PORT` and optional `FRONTEND_ORIGIN`.

## Architecture notes

- The current project is a monolithic Node app.
- `server.ts` runs Express.
- In staging/production, Express serves the Vite `dist/` bundle.
- No server-side database is currently used.
- Product data is still mock/localStorage or in-memory in the prototype.
- `DATABASE_URL` remains documented as a future placeholder.
- `CHANNEL_MANAGER_MODE=mock` is recommended for QA unless a safe staging Channel Manager exists.

## Validation

Commands tested:

```bash
npm run i18n:audit
npm run lint
npm run build
docker compose config
docker compose build
```

Docker Compose was also smoke-tested on an alternate local port with `/api/health` returning `200`.

## Manual setup still required

- Create DNS record for `staging.roomix.com.br` or `qa.roomix.com.br` pointing to the VPS.
- Configure Caddy or Nginx reverse proxy on the VPS.
- Configure GitHub Secrets:
  - `STAGING_HOST`
  - `STAGING_USER`
  - `STAGING_SSH_KEY`
  - `STAGING_PATH`
  - `STAGING_ENV_FILE` optional/recommended
- Ensure the VPS can pull the GitHub repository.
- Create/push the `staging` branch.

## Security

- No real secrets were committed.
- `.env`, staging env files, logs, pids, local database files, uploads, backups and build outputs are ignored.
- Frontend no longer injects `GEMINI_API_KEY` through Vite config.

## QA impact

After deploy, Marina can access the QA environment in the browser through the configured staging subdomain. She does not need to clone the project, run npm or use a terminal.
