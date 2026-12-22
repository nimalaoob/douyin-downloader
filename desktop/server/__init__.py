"""Douzy Personal desktop backend (extended REST service for the Electron shell).

Lives alongside ``server/app.py`` (the CLI's minimal REST subset). This module
reuses the same engine (cli.main.download_url / server.jobs.JobManager) and adds
the endpoints the desktop UI needs: settings, history, job control, cookie
status, QR login capture, resolve, following/my-content sync.
"""
