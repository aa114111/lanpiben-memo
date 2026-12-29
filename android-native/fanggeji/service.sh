#!/system/bin/sh
# 蓝皮本内置 KSU / APatch 模块：防格机守护（id: fanggeji）
#
# 在 root 下常驻，做三件事：
#   1) 每 2 秒扫一遍正在运行的命令：某个 shell 或危险工具（rm、dd、mkfs…）的命令行里有明显的“格机”指令
#      （删除 /data、/system 等目录或其通配符，写 /dev/block，mkfs，fastboot erase…），就结束该进程并记日志；
#   2) 每 1 秒做一次行为检查：
#      - 有进程以写方式打开 /dev/block/* 块设备（格机 / 清闪存最后都要落到块设备上），结束它并记日志；
#      - 有进程执行的是临时 / 自解压目录（gztmp*、/tmp、/data/local/tmp…）里释放出来的纯数字文件名可执行文件
#        （自解压格机脚本的典型手法：shell 外壳 + gzip 压缩的原生 ELF），结束它并记日志；
#   3) 每 60 秒扫一遍其他模块里的脚本（service.sh / post-fs-data.sh / action.sh…）：发现同样的危险指令，
#      就给那个模块创建 disable 文件（下次开机不再加载）并记日志。
#
# 这是启发式防护：没有内核态拦截，可能有误判，也可能被绕过（比如程序启动后不到 1 秒就写完块设备），不能替代备份。
# 日志：/data/adb/fanggeji/guard.log，隔离记录：/data/adb/fanggeji/quarantine.log
# 测试时可用环境变量 FG_PROC 把 /proc 指到假的目录（scripts/test-fanggeji.mjs）。

MODDIR=${0%/*}
[ -d "$MODDIR" ] || exit 0
[ -f "$MODDIR/disable" ] && exit 0
MODID=fanggeji
PROC=${FG_PROC:-/proc}
STATE_DIR=/data/adb/fanggeji
LOG=$STATE_DIR/guard.log
QUARANTINE=$STATE_DIR/quarantine.log

mkdir -p "$STATE_DIR" 2>/dev/null
chmod 700 "$STATE_DIR" 2>/dev/null
: >> "$LOG" 2>/dev/null
: >> "$QUARANTINE" 2>/dev/null

log() {
  echo "$(date '+%m-%d %H:%M:%S') $*" >> "$LOG" 2>/dev/null
  # 只保留最近 200 行
  if [ -f "$LOG" ]; then
    tail -n 200 "$LOG" > "$LOG.tmp" 2>/dev/null && mv -f "$LOG.tmp" "$LOG" 2>/dev/null
  fi
}

# 判断一段命令行是不是明显的格机 / 清数据命令。引号里的 * 是普通字符（只匹配字面通配符），引号外的 * 才是通配。
fg_is_danger_cmd() {
  cmd="$1"
  # 去掉引号和分号再匹配 rm 指令：/proc/*/cmdline 里本来就没有引号，但模块脚本里常有 sh -c "rm -rf /data" 这种写法
  cmd_q=$(printf '%s' "$cmd" | tr "\"';" '   ' 2>/dev/null)
  [ -n "$cmd_q" ] || cmd_q=$cmd
  # 格式化 / 分区 / 清数据工具
  case "$cmd" in
    *"mkfs."*|*" mkfs"*|*"/mkfs"*|*"mke2fs"*|*"make_ext4fs"*|*"make_f2fs"*|*"wipefs"*|*"sgdisk"*|*"fastboot erase"*|*"fastboot format"*|*"--wipe_data"*) return 0 ;;
  esac
  # 直接写块设备
  case "$cmd" in
    *"of=/dev/block"*|*"> /dev/block/"*|*">/dev/block/"*) return 0 ;;
  esac
  # 直接删除根目录（rm -rf / 后面是空格或结尾）
  case " $cmd_q " in
    *" rm -rf / "*|*" rm -fr / "*|*" rm -r -f / "*|*" rm -f -r / "*|*" rm -rfv / "*|*" rm -Rf / "*|*" rm -fR / "*) return 0 ;;
    *" rm -rf /* "*|*" rm -fr /* "*|*" rm -r -f /* "*|*" rm -f -r /* "*|*" rm -rfv /* "*|*" rm -Rf /* "*|*" rm -fR /* "*) return 0 ;;
  esac
  # 删除整个数据 / 系统目录，或删除该目录下的全部内容（rm -rf /data/* 这种字面通配符）
  for t in /data /data/adb /system /vendor /product /odm /sdcard /storage /mnt /cache /persist /metadata; do
    case " $cmd_q " in
      *" rm -rf $t "*|*" rm -fr $t "*|*" rm -r -f $t "*|*" rm -f -r $t "*|*" rm -rfv $t "*|*" rm -Rf $t "*|*" rm -fR $t "*|*" rm -rf $t/*"*|*" rm -fr $t/*"*|*" rm -r -f $t/*"*) return 0 ;;
    esac
  done
  return 1
}

# 扫描其他模块里的脚本，发现危险指令就创建 disable 文件（下次开机生效）
fg_scan_modules() {
  for root in /data/adb/modules /data/adb/modules_update; do
    [ -d "$root" ] || continue
    for dir in "$root"/*; do
      [ -d "$dir" ] || continue
      id=${dir##*/}
      [ "$id" = "$MODID" ] && continue
      [ -f "$dir/disable" ] && continue
      hit=""
      for f in service.sh post-fs-data.sh late_start.sh action.sh uninstall.sh customize.sh boot-completed.sh; do
        [ -f "$dir/$f" ] || continue
        # 跳过以 # 开头的注释行，避免注释里的示例被误判
        while IFS= read -r line; do
          case "$line" in \#*|"") continue ;; esac
          if fg_is_danger_cmd "$line"; then hit="$f"; break; fi
        done < "$dir/$f"
        [ -n "$hit" ] && break
      done
      if [ -n "$hit" ]; then
        : > "$dir/disable" 2>/dev/null && {
          echo "$(date '+%Y-%m-%d %H:%M:%S') 已停用模块 $id（$hit 含疑似格机指令，下次开机不再加载）" >> "$QUARANTINE" 2>/dev/null
          log "已停用模块 $id：$hit 里发现疑似格机指令"
        }
      fi
    done
  done
}

# 结束进程（单独包一层，测试时可以替换掉）
fg_kill() {
  kill -9 "$1" 2>/dev/null
}

# 扫描进程：只看 shell 和 rm / dd / mkfs 等危险工具本身（grep、tail 之类的进程不会被误伤）
fg_scan_procs() {
  for p in "$PROC"/[0-9]*; do
    pid=${p##*/}
    case "$pid" in *[!0-9]*) continue ;; esac
    [ "$pid" = "$$" ] && continue
    [ -r "$p/cmdline" ] || continue
    raw=$(tr '\0' ' ' < "$p/cmdline" 2>/dev/null)
    [ -n "$raw" ] || continue
    rest=${raw# }
    exe=${rest%% *}
    exe=${exe##*/}
    case "$exe" in
      sh|mksh|bash|ash|dash|toybox|busybox|su|rm|dd|mkfs*|mke2fs*|make_ext4fs|make_f2fs|wipefs|sgdisk) ;;
      *) continue ;;
    esac
    if fg_is_danger_cmd "$raw"; then
      fg_kill "$pid"
      log "已结束危险命令 (pid $pid)：$raw"
    fi
  done
}

# 写块设备时不用被拦的系统组件（分区管理、OTA、开机文件系统检查）
fg_block_safe_exe() {
  case "$1" in
    init|vold|recovery|fastbootd|update_engine|update_verifier|e2fsck|fsck.*|e2fsdroid|mke2fs|make_f2fs|tune2fs|resize2fs|mkfs.*|sload_f2fs) return 0 ;;
  esac
  return 1
}

# 读 /proc/<pid>/fdinfo/<fd>，判断这个 fd 是不是以写方式打开的（flags 是八进制，最后一位 1=只写 2=读写 3=读写）
fg_fd_writable() {
  [ -r "$1" ] || return 1
  fl=""
  while IFS= read -r ln; do
    case "$ln" in flags:*) fl=$ln ;; esac
  done < "$1" 2>/dev/null
  fl=${fl#flags:}
  case "$fl" in *1|*2|*3) return 0 ;; esac
  return 1
}

# 行为检查一：任何不在白名单里的进程，只要以写方式打开了 /dev/block/* 块设备，就结束它
# （用一次 ls 列出所有进程的 fd 链接，避免每个 fd 都 fork 一个 readlink）
fg_scan_block_writers() {
  hits=$(ls -l "$PROC"/[0-9]*/fd/* 2>/dev/null | grep -F -- ' -> /dev/block/')
  [ -n "$hits" ] || return 0
  printf '%s\n' "$hits" | while IFS= read -r line; do
    path=${line%% -> *}
    pid=${path#*"$PROC/"}
    pid=${pid%%/*}
    case "$pid" in ''|*[!0-9]*) continue ;; esac
    [ "$pid" = "$$" ] && continue
    tgt=${line#* -> }
    fd=${path##*/}
    exe=$(readlink "$PROC/$pid/exe" 2>/dev/null)
    exe=${exe% (deleted)}
    exe=${exe##*/}
    fg_block_safe_exe "$exe" && continue
    fg_fd_writable "$PROC/$pid/fdinfo/$fd" || continue
    cmd=$(tr '\0' ' ' < "$PROC/$pid/cmdline" 2>/dev/null)
    [ -n "$cmd" ] || cmd="(exe: ${exe:-未知})"
    fg_kill "$pid"
    log "已结束写块设备的进程 (pid $pid, 写入 $tgt)：$cmd"
  done
}

# 行为检查二：执行文件在临时 / 自解压目录里、文件名是纯数字的进程（自解压格机脚本释放原生 ELF 的典型特征）
fg_scan_temp_exec() {
  hits=$(ls -l "$PROC"/[0-9]*/exe 2>/dev/null | grep -E -- ' -> (/gztmp[^ ]*|/tmp|/data/local/tmp)/([^ ]*/)?[0-9]+( \(deleted\))?$')
  [ -n "$hits" ] || return 0
  printf '%s\n' "$hits" | while IFS= read -r line; do
    path=${line%% -> *}
    pid=${path#*"$PROC/"}
    pid=${pid%%/*}
    case "$pid" in ''|*[!0-9]*) continue ;; esac
    [ "$pid" = "$$" ] && continue
    exe=${line#* -> }
    cmd=$(tr '\0' ' ' < "$PROC/$pid/cmdline" 2>/dev/null)
    [ -n "$cmd" ] || cmd="$exe"
    fg_kill "$pid"
    log "已结束临时目录里的可疑可执行文件 (pid $pid, exe $exe)：$cmd"
  done
}

# 模块目录被删除（卸载）或被停用后，自己退出
mod_tick=0
while [ -d "$MODDIR" ] && [ ! -f "$MODDIR/disable" ]; do
  fg_scan_block_writers
  fg_scan_temp_exec
  # 命令行扫描要逐个进程读 cmdline，开销大一些，每 2 秒一次
  if [ $((mod_tick % 2)) -eq 0 ]; then
    fg_scan_procs
  fi
  if [ "$mod_tick" -le 0 ]; then
    fg_scan_modules
    mod_tick=60
  fi
  mod_tick=$((mod_tick - 1))
  sleep 1
done
exit 0
