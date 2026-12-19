#!/bin/zsh
# Eva doctor: the same checks as setup, changing nothing. Run it when something is not working.
# Microphone, Accessibility and Screen Recording cannot be read reliably from here: see Eva > Settings > Connections.
exec "${0:A:h}/setup.sh" --check "$@"
