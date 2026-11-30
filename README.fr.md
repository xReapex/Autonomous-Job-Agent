# Autonomous Job Agent

Un agent IA auto-hébergé qui cherche des offres d’emploi et postule à ta place. Il surveille 18 sites,
garde les offres qui collent à ton CV et remplit les formulaires dans un vrai navigateur. Tu gardes le
dernier mot.

Basé sur [Hermes Agent](https://github.com/NousResearch/hermes-agent) et Claude, avec ton abonnement Claude
**ou** une clé API. · [English](README.md)

## Installation

Il te faut un serveur Linux allumé en permanence (un petit VPS suffit) et un abonnement Claude Pro/Max ou
une clé API.

```bash
git clone https://github.com/xReapex/Autonomous-Job-Agent.git
cd Autonomous-Job-Agent
./install.sh
```

Le script te demande trois choses :
- **abonnement ou clé API** ;
- **où recevoir les notifications** : ntfy (sans compte), Telegram, Discord, Slack ou e-mail ;
- **ton CV** : l’IA le lit, te propose tes réglages de recherche en un seul message, et tu réponds « ok »
  ou tu corriges.

Ensuite, connecte-toi une fois à tes sites d’emploi dans le navigateur de l’agent ([comment](docs/guide.md#quick-start)) et regarde-le tourner en
**simulation**. Quand les rapports te conviennent, mets `DRY_RUN=0` dans `.env`.

Tu as Claude Code ou Codex ? Ouvre le dépôt et dis-lui « installe-moi ça » : [AGENTS.md](AGENTS.md) le guide.

## Sécurité

- Il démarre en simulation et n’envoie rien tant que tu ne l’as pas activé.
- Il vérifie que l’employeur existe vraiment avant de postuler.
- Il ne contourne jamais de CAPTCHA : une offre qu’il n’arrive pas à envoyer passe dans ta liste « à faire
  à la main ».
- Il n’invente jamais de réponse : s’il lui manque une info, il te la demande.
- `touch data/STOP` arrête tout.

Les candidatures partent à ton nom : relis les premières et respecte les conditions des sites.

Guide complet (en anglais) : [docs/guide.md](docs/guide.md). Licence MIT.
