# Sourced by the hooks.
CLI="${CONTAINER_CLI:-}"
if [ -z "$CLI" ]; then
  if command -v podman >/dev/null; then CLI=podman; else CLI=docker; fi
fi

# container <service> -> the id of this task's running container for it
container() {
  "$CLI" ps -q \
    --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME" \
    --filter "label=com.docker.compose.service=$1"
}
