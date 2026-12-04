@echo off
REM One-time setup on Windows: creates a private Python environment and installs packages.
cd /d "%~dp0"
python -m venv .venv || (echo Python 3.10+ is required: https://www.python.org/downloads/ & pause & exit /b 1)
.venv\Scripts\python -m pip install --upgrade pip
.venv\Scripts\python -m pip install -r requirements.txt
if not exist .env copy .env.example .env
.venv\Scripts\python backend\manage.py
echo.
echo Setup finished. Your first sign-in details are in data\FIRST-LOGIN.txt
echo Optional: run  .venv\Scripts\python backend\manage.py demo   to load sample data.
echo Start the system with run.bat
pause
