import json
import os
import plistlib
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

NAME = '小红书多账号采集工作台'
IDENTIFIER = 'com.xujack.xhscollector.multiaccount'
ROOT = Path(__file__).resolve().parents[1]
TARGET = Path('/Applications') / (NAME + '.app')
REGISTER = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister'


def validate(bundle):
    if bundle.is_symlink() or bundle.name != TARGET.name:
        raise ValueError(f'不替换未知应用：{bundle}')
    with (bundle / 'Contents/Info.plist').open('rb') as stream:
        info = plistlib.load(stream)
    if info.get('CFBundleIdentifier') != IDENTIFIER or info.get('CFBundleExecutable') != NAME:
        raise ValueError(f'应用身份不匹配：{bundle}')
    return info['CFBundleShortVersionString']


def instances(bundle):
    exe = str(bundle / 'Contents/MacOS' / NAME)
    rows = subprocess.check_output(['/bin/ps', '-axo', 'pid=,command='], encoding='utf-8', errors='surrogateescape')
    return [int(pid) for pid, cmd in (line.strip().split(None, 1) for line in rows.splitlines() if len(line.split(None, 1)) == 2) if cmd == exe or cmd.startswith(exe + ' ')]


def quit_normally(bundle):
    for pid in instances(bundle):
        script = f"ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier({pid}).terminate"
        subprocess.run(['/usr/bin/osascript', '-l', 'JavaScript', '-e', script], check=True, stdout=subprocess.DEVNULL)
    for _ in range(60):
        if not instances(bundle):
            return
        time.sleep(0.25)
    raise RuntimeError(f'未能正常退出；请保存并手动退出后重试：{bundle}')


def install(source):
    if sys.platform != 'darwin' or source.resolve() == TARGET or not source.is_absolute():
        raise ValueError('需要 macOS 上本次构建的独立临时路径')
    version = json.loads((ROOT / 'package.json').read_text())['version']
    if validate(source) != version:
        raise ValueError('安装包不是当前源码版本')
    if TARGET.exists():
        current = validate(TARGET)
        if tuple(map(int, current.split('.'))) > tuple(map(int, version.split('.'))):
            raise ValueError('拒绝降级本机工作台')
    release = ROOT / 'release'
    duplicates = [item for item in release.rglob(TARGET.name) if item.parent.name == 'mac-arm64' and item.resolve() == item and not release.is_symlink()]
    for item in duplicates:
        validate(item)
    subprocess.run(['/usr/bin/codesign', '--verify', '--deep', '--strict', str(source)], check=True)
    stage = Path(tempfile.mkdtemp(prefix='.xhs-install-', dir=TARGET.parent))
    new = stage / TARGET.name
    old = stage / 'previous'
    try:
        subprocess.run(['/usr/bin/ditto', str(source), str(new)], check=True)
        subprocess.run(['/usr/bin/codesign', '--verify', '--deep', '--strict', str(new)], check=True)
        for item in [*duplicates, TARGET]:
            quit_normally(item)
        if TARGET.exists():
            TARGET.rename(old)
        try:
            new.rename(TARGET)
            profile = ROOT / '.local-data' / 'previews' / 'current'
            profile.mkdir(parents=True, exist_ok=True)
            subprocess.run(['/usr/bin/open', '-a', str(TARGET), '--args', f'--user-data-dir={profile}'], check=True)
            for _ in range(40):
                if instances(TARGET):
                    break
                time.sleep(0.25)
            time.sleep(1)
            if not instances(TARGET):
                raise RuntimeError('新版本未能从固定路径启动')
        except BaseException:
            if TARGET.exists():
                quit_normally(TARGET)
                TARGET.rename(new)
            if old.exists():
                old.rename(TARGET)
            raise
        if old.exists():
            shutil.rmtree(old)
        for item in duplicates:
            if instances(item):
                raise RuntimeError(f'副本重新启动，未删除：{item}')
            validate(item)
            subprocess.run([REGISTER, '-u', str(item)], stdout=subprocess.DEVNULL, check=False)
            shutil.rmtree(item)
        subprocess.run([REGISTER, '-f', str(TARGET)], check=True)
        print(f'已安装并打开 v{version}：{TARGET}；已清理 {len(duplicates)} 个旧构建。')
    finally:
        if old.exists():
            print(f'保留恢复目录：{stage}', file=sys.stderr)
        else:
            shutil.rmtree(stage)


if __name__ == '__main__':
    install(Path(sys.argv[1]))
