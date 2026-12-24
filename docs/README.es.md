<div align="center">

<img src="./assets/banner.jpg" alt="KIRA_BOT Banner" width="100%" />

# KIRA_BOT — Documentación en Español

**Bot avanzado de automatización para WhatsApp con Inteligencia Artificial, Integraciones Autónomas de APIs, Administración de Grupos y Panel Web.**

Desarrollado por **BRIZNA-DEV** · Optimizado para **Termux / Android / ARM64**

[English](../README.md) · [Español](./README.es.md) · [Catálogo de APIs](./API_CATALOG.md)

</div>

---

## Descripción General

**KIRA_BOT** es un proyecto profesional, modular y de código abierto diseñado para ejecutarse en **Termux (Android ARM64)** sin requerir permisos root ni escanear códigos QR. Integra vinculación por **Pairing Code**, base de datos **SQLite** (WASM puro `sql.js`), sistema central de **IA multiproveedor**, **Autonomous API Manager**, **API Discovery Engine**, moderación avanzada de grupos, utilidades multimedia, plugins dinámicos y un panel web llamado **KIRA_BOT Control Center**.

## Características Principales

- **Conexión por Pairing Code**: Vincula tu número telefónico directamente en la terminal de Termux, guarda sesiones en `sessions/default/` y se reconecta automáticamente.
- **Administración y Protección de Grupos**: Bienvenidas y despedidas configurables, antilink, antispam (mensajes repetidos), antiflood, anti-invitaciones, filtro de palabras prohibidas, advertencias con auto-expulsión, promover/quitar admins, menciones (`!tagall`, `!hidetag`), encuestas (`!poll`) y registro de eventos.
- **Autonomous API Manager & Discovery Engine**: 29 integraciones reales catalogadas (21 APIs gratuitas sin clave verificadas en línea). Detecta límites `429`, APIs caídas y deprecaciones (por ejemplo, detectó que `restcountries.com/v3.1` está deprecada y enruta automáticamente a `APICountries`).
- **IA Multiproveedor**: Soporte para **Google Gemini**, **Groq Cloud**, **OpenRouter** y proveedores compatibles con **OpenAI API**, con memoria conversacional en SQLite y cambio automático de respaldo.
- **KIRA_BOT Control Center**: Dashboard web negro/gris oscuro/morado, responsive para pantallas Android, autenticado, con WebSocket en tiempo real, gráficas SVG, bóveda cifrada **AES-256-GCM** para API Keys y administrador de plugins.

## Instalación en Termux (Android ARM64)

### Desde `KIRA_BOT.zip` en Descargas

```bash
termux-setup-storage
cp ~/storage/downloads/KIRA_BOT.zip ~/
cd ~
unzip KIRA_BOT.zip
cd KIRA_BOT
chmod +x install.sh start.sh
./install.sh
./start.sh
```

### Desde GitHub

```bash
pkg update && pkg upgrade -y
pkg install -y git nodejs-lts ffmpeg unzip
git clone https://github.com/brizna-dev/KIRA_BOT.git
cd KIRA_BOT
chmod +x install.sh start.sh
./install.sh
./start.sh
```

## Vinculación con Pairing Code

Al ejecutar `./start.sh`, introduce tu número telefónico con código de país (sin `+` ni espacios, por ejemplo `5215512345678`). El sistema mostrará un código de 8 caracteres para introducir en:

> **WhatsApp → Dispositivos vinculados → Vincular con el número de teléfono**

## Panel Web (KIRA_BOT Control Center)

Disponible localmente en: `http://127.0.0.1:3000`

- **Usuario**: `admin` (configurable con `DASHBOARD_USERNAME` en `.env`)
- **Contraseña**: definida en `DASHBOARD_PASSWORD` o generada automáticamente en `data/.dashboard_auth`.
- También puedes iniciarlo solo en modo panel con `./start.sh --dashboard`.

## Comandos Disponibles

- **Generales**: `!help`, `!menu`, `!ping`, `!info`, `!owner`, `!uptime`, `!runtime`, `!stats`
- **Administración**: `!kick`, `!warn`, `!warnings`, `!resetwarn`, `!promote`, `!demote`, `!tagall`, `!hidetag`, `!groupinfo`, `!admins`, `!poll`
- **Protección**: `!antilink on/off`, `!antispam on/off`, `!antiflood on/off`, `!filter on/off`, `!antiinvite on/off`, `!welcome on/off`, `!goodbye on/off`
- **Multimedia**: `!sticker`, `!toimg`, `!tourl`, `!tomp3`, `!compress`, `!translate`
- **Información**: `!weather`, `!news`, `!wiki`, `!currency`, `!country`, `!technology`
- **Inteligencia Artificial**: `!ai`, `!ask`, `!gemini`, `!groq`, `!openrouter`
- **Plugins**: `!mdn`, `!cat`, `!apistatus`

## Solución de Problemas

- **Comandos multimedia requieren ffmpeg**: Ejecuta `pkg install ffmpeg` en Termux.
- **No hay clave de IA configurada**: Obtén una clave gratuita en [Google AI Studio](https://aistudio.google.com/apikey), [Groq Console](https://console.groq.com/keys) o [OpenRouter](https://openrouter.ai/keys) y añádela desde **Dashboard → AI Settings** o en `.env`.
- **Reiniciar sesión de WhatsApp**: Borra el contenido de `sessions/default/` y ejecuta `./start.sh`.

## Licencia y Créditos

Licencia **MIT** — Copyright (c) 2026 **BRIZNA-DEV**.
Repositorio oficial: https://github.com/brizna-dev/KIRA_BOT
