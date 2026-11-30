const OPEN_BENEATH = [
  "import os, sys",
  "root = sys.argv[1]",
  "parts = [part for part in sys.argv[2].split('/') if part]",
  "def open_parent(create=False):",
  "  fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)",
  "  for part in parts[:-1]:",
  "    if create:",
  "      try: os.mkdir(part, mode=0o700, dir_fd=fd)",
  "      except FileExistsError: pass",
  "    child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)",
  "    os.close(fd)",
  "    fd = child",
  "  return fd",
].join("\n");

export const containerWorkspaceReadScript = [
  OPEN_BENEATH,
  "parent = open_parent()",
  "name = parts[-1] if parts else '.'",
  "fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=parent)",
  "limit = int(sys.argv[3])",
  "with os.fdopen(fd, 'rb') as source:",
  "  content = source.read() if limit < 0 else source.read(limit + 1)",
  "if limit >= 0 and len(content) > limit: sys.exit(42)",
  "import base64",
  "sys.stdout.write(base64.b64encode(content).decode())",
].join("\n");

export const containerWorkspaceWriteScript = [
  OPEN_BENEATH,
  "parent = open_parent(create=True)",
  "name = parts[-1] if parts else '.'",
  "fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600, dir_fd=parent)",
  "with os.fdopen(fd, 'wb') as target:",
  "  target.write(sys.stdin.buffer.read())",
  "  os.fchmod(target.fileno(), 0o700 if sys.argv[3] == 'true' else 0o600)",
].join("\n");

export const containerWorkspaceListScript = [
  OPEN_BENEATH,
  "parent = open_parent()",
  "name = parts[-1] if parts else '.'",
  "fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)",
  "import json, stat",
  "out = []",
  "for item in os.listdir(fd):",
  "  info = os.stat(item, dir_fd=fd, follow_symlinks=False)",
  "  if stat.S_ISLNK(info.st_mode): continue",
  "  path = '/'.join(x for x in (sys.argv[2], item) if x)",
  "  out.append({'path': path, 'kind': 'dir' if stat.S_ISDIR(info.st_mode) else 'file', 'size': info.st_size, **({'executable': True} if stat.S_ISREG(info.st_mode) and bool(info.st_mode & stat.S_IXUSR) else {})})",
  "print(json.dumps(sorted(out, key=lambda x: x['path'])))",
].join("\n");
