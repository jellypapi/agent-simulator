// Cheap, read-only accounting. One process-table snapshot, *only* the target
// trees charged via physical footprint (not RSS, which repeats shared maps).
#include <sys/sysctl.h>
#include <sys/resource.h>
#include <libproc.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <errno.h>
#include <signal.h>
#include <arpa/inet.h>
#include <ctype.h>

static struct kinfo_proc *table;
static int count;
static uint64_t tally(pid_t pid, int depth) {
    struct rusage_info_v0 r;
    uint64_t bytes = 0;
    if (!proc_pid_rusage(pid, RUSAGE_INFO_V0, (rusage_info_t *)&r))
        bytes = r.ri_phys_footprint;
    if (depth > 12) return bytes;
    for (int i = 0; i < count; i++)
        if (table[i].kp_eproc.e_ppid == pid && table[i].kp_proc.p_pid != pid)
            bytes += tally(table[i].kp_proc.p_pid, depth + 1);
    return bytes;
}

// A simulator's boot is identified by its current launchd_sim, not its name.
// Only its argv (never its environment) is searched. Nothing from it is printed.
static int matches(pid_t pid, const char *id) {
    int mib[] = {CTL_KERN, KERN_PROCARGS2, pid};
    char buf[262144];
    size_t n = sizeof buf;
    if (sysctl(mib, 3, buf, &n, NULL, 0) || n < sizeof(int)) return 0;
    int argc;
    memcpy(&argc, buf, sizeof argc);
    char *s = buf + sizeof argc, *end = buf + n;
    while (s < end && *s) s++;
    while (s < end && !*s) s++;
    for (int i = 0; i < argc && s < end; i++) {
        size_t len = strnlen(s, end - s);
        if (s + len >= end) return 0;
        if (strstr(s, id)) return 1;
        s += len + 1;
    }
    return 0;
}
// Headless AVDs started by other tools sometimes have no discovery file.
// Accept an explicit console port only when this exact SDK process owns
// BOTH loopback listeners. Otherwise mark the profile busy, never guess.
static int listens(pid_t pid, int port) {
    int bytes = proc_pidinfo(pid, PROC_PIDLISTFDS, 0, NULL, 0);
    if (bytes <= 0 || bytes > 1024 * 1024) return 0;
    bytes += 16 * sizeof(struct proc_fdinfo);
    struct proc_fdinfo *fds = malloc(bytes);
    if (!fds) return 0;
    int n = proc_pidinfo(pid, PROC_PIDLISTFDS, 0, fds, bytes);
    int mask = 0;
    for (int i = 0; i < n / (int)sizeof(*fds) && mask != 3; i++) {
        if (fds[i].proc_fdtype != PROX_FDTYPE_SOCKET) continue;
        struct socket_fdinfo info;
        if (proc_pidfdinfo(pid, fds[i].proc_fd, PROC_PIDFDSOCKETINFO, &info, sizeof info) != sizeof info ||
            info.psi.soi_kind != SOCKINFO_TCP) continue;
        const struct tcp_sockinfo *tcp = &info.psi.soi_proto.pri_tcp;
        const struct in_sockinfo *ip = &tcp->tcpsi_ini;
        if (tcp->tcpsi_state != TSI_S_LISTEN || info.psi.soi_family != AF_INET ||
            ntohl(ip->insi_laddr.ina_46.i46a_addr4.s_addr) != INADDR_LOOPBACK) continue;
        int value = ntohs((uint16_t)ip->insi_lport);
        if (value == port) mask |= 1;
        if (value == port+1) mask |= 2;
    }
    free(fds);
    return mask == 3;
}
static void avd(pid_t pid, const char *sdk) {
    char path[PROC_PIDPATHINFO_MAXSIZE];
    if (proc_pidpath(pid, path, sizeof path) <= 0 || strncmp(path,sdk,strlen(sdk))) return;
    const char *suffix = path + strlen(sdk);
    if (*suffix && strcmp(suffix, "-headless")) return;
    int mib[] = {CTL_KERN, KERN_PROCARGS2, pid}, argc;
    char buf[262144];
    size_t n = sizeof buf;
    if (sysctl(mib,3,buf,&n,NULL,0) || n < sizeof argc) return;
    memcpy(&argc,buf,sizeof argc);
    char *s=buf+sizeof argc, *end=buf+n;
    while (s<end && *s) s++;
    while (s<end && !*s) s++;
    // Only the AVD name and integer port are exported, never other argv or env.
    const char *key=NULL;
    int field=0;
    long port=0;
    for (int i=0; i<argc && s<end; i++) {
        size_t len=strnlen(s,end-s);
        if (s+len>=end) return;
        if (field==1) key=s;
        else if (field==2) {
            char *tail;
            port=strtol(s,&tail,10);
            if (*tail) port=0;
        }
        field=!strcmp(s,"-avd")?1:!strcmp(s,"-port")?2:0;
        s+=len+1;
    }
    if (!key || !isalnum((unsigned char)*key) || strlen(key)>96) return;
    for (const char *c=key; *c; c++) if (!isalnum((unsigned char)*c) && !strchr("._-",*c)) return;
    if (port<=1024 || port>=65535 || !listens(pid,(int)port)) port=0;
    printf("%d %ld %s\n",pid,port,key);
}

// A dormant pipe guard for things *we* launch. EOF after the host crashes
// is not a normal release. Check the exact PID, owner, executable and birth
// timestamp again before shutdown. A reused PID or a reboot is never ours.
static int read_process(pid_t pid, struct kinfo_proc *info) {
    int mib[] = {CTL_KERN, KERN_PROC, KERN_PROC_PID, pid};
    size_t n = sizeof *info;
    return !sysctl(mib, 4, info, &n, NULL, 0) && n == sizeof *info &&
        info->kp_eproc.e_ucred.cr_uid == getuid() && info->kp_proc.p_pid == pid;
}

static int guard(pid_t pid, const char *target, long long started) {
    struct kinfo_proc first, now;
    if (pid < 2 || !read_process(pid,&first)) return 0;
    int sim = strlen(target)==36 && started>0;
    if (sim) {
        if (strcmp(first.kp_proc.p_comm,"launchd_sim") || !matches(pid,target) ||
            first.kp_proc.p_starttime.tv_sec != started) return 0;
    } else if (first.kp_eproc.e_ppid!=getppid()) return 0;
    char cancel;
    ssize_t result;
    do { result=read(STDIN_FILENO,&cancel,1); } while (result<0 && errno==EINTR);
    if (result!=0) return 0;
    usleep(250000);
    if (getppid()!=1 || !read_process(pid,&now) ||
        now.kp_proc.p_starttime.tv_sec!=first.kp_proc.p_starttime.tv_sec ||
        now.kp_proc.p_starttime.tv_usec!=first.kp_proc.p_starttime.tv_usec) return 0;
    if (sim) {
        if (strcmp(now.kp_proc.p_comm,"launchd_sim") || !matches(pid,target)) return 0;
        execl("/usr/bin/xcrun","xcrun","simctl","shutdown",target,(char *)NULL);
        return 3;
    }
    const char *cmd=now.kp_proc.p_comm;
    if ((!strcmp(target,"android") && (!strncmp(cmd,"qemu-system",11) || !strcmp(cmd,"emulator"))) ||
        (!strcmp(target,"stream") && !strcmp(cmd,"Baguette"))) kill(pid,SIGTERM);
    return 0;
}

int main(int argc, char **argv) {
    if (argc==5 && !strcmp(argv[1],"--guard")) return guard(atoi(argv[2]),argv[3],atoll(argv[4]));
    int mib[] = {CTL_KERN, KERN_PROC, KERN_PROC_UID, (int)getuid()};
    size_t size = 0;
    if (sysctl(mib, 4, NULL, &size, NULL, 0)) return 1;
    size += 256 * sizeof *table;
    table = calloc(1, size);
    if (!table || sysctl(mib, 4, table, &size, NULL, 0)) return 2;
    count = (int)(size / sizeof *table);
    int avds = argc == 3 && !strcmp(argv[1], "--avds");
    for (int i = 0; i < count; i++) {
        struct extern_proc *p = &table[i].kp_proc;
        int ios = !strcmp(p->p_comm, "launchd_sim");
        if (!ios && strncmp(p->p_comm, "qemu-system", 11) && strcmp(p->p_comm,"emulator")) continue;
        if (avds) {
            if (!ios) avd(p->p_pid,argv[2]);
            continue;
        }
        for (int j = 1; j < argc; j++) {
            if (ios ? strlen(argv[j]) != 36 || !matches(p->p_pid, argv[j]) : strlen(argv[j]) == 36 || p->p_pid != atoi(argv[j])) continue;
            printf("%d %d %lld %llu\n", j - 1, p->p_pid, (long long)p->p_starttime.tv_sec,
                   (unsigned long long)tally(p->p_pid, 0));
            break;
        }
    }
    free(table);
    return 0;
}
