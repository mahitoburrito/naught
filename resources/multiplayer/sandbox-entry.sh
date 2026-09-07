#!/bin/sh
set -eu
# The root bootstrap is fixed image code. Fail closed before starting any user code.
# The agent has no capabilities, no host mounts, and can contact only its own proxy.
case "${OPENUI_PROXY_IP:-}" in ''|*[!0-9.]*) echo 'Missing proxy address' >&2; exit 1;; esac
iptables -P OUTPUT DROP
iptables -P INPUT DROP
iptables -P FORWARD DROP
iptables -A INPUT -i lo -j ACCEPT
iptables -A INPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
iptables -A OUTPUT -o lo -j ACCEPT
iptables -A OUTPUT -d "$OPENUI_PROXY_IP" -p tcp --dport 8080 -j ACCEPT
ip6tables -P OUTPUT DROP
ip6tables -P INPUT DROP
ip6tables -P FORWARD DROP
ip6tables -A INPUT -i lo -j ACCEPT
ip6tables -A OUTPUT -o lo -j ACCEPT
export HOME=/home/node
export HTTP_PROXY="http://$OPENUI_PROXY_IP:8080" HTTPS_PROXY="http://$OPENUI_PROXY_IP:8080"
export http_proxy="$HTTP_PROXY" https_proxy="$HTTPS_PROXY" NO_PROXY=localhost,127.0.0.1
exec setpriv --reuid=1000 --regid=1000 --init-groups --bounding-set=-all --inh-caps=-all --ambient-caps=-all --no-new-privs \
  tmux -f /dev/null new-session -s workspace 'printf "Private workspace. Run claude or codex to sign in here.\nNo laptop files or logins were copied here.\n"; exec bash --noprofile --norc'
