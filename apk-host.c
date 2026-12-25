// Apple Silicon local preview supervisor. The only process it can signal is
// its own unreaped child. The only directory it removes is its mkdtemp result.
// Sleep on kqueue (parent pipe + child exit), including while the page is hidden.
#include <arpa/inet.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <libproc.h>
#include <limits.h>
#include <removefile.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/event.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/sysctl.h>
#include <sys/wait.h>
#include <unistd.h>

static int owns_listener(pid_t pid, int port) {
    int bytes = proc_pidinfo(pid, PROC_PIDLISTFDS, 0, NULL, 0);
    if (bytes <= 0 || bytes > 1024 * 1024) return 0;
    bytes += 16 * sizeof(struct proc_fdinfo);
    struct proc_fdinfo *fds = malloc(bytes);
    if (!fds) return 0;
    int n = proc_pidinfo(pid, PROC_PIDLISTFDS, 0, fds, bytes);
    int found = 0;
    for (int i = 0; i < n / (int)sizeof(*fds); i++) {
        if (fds[i].proc_fdtype != PROX_FDTYPE_SOCKET) continue;
        struct socket_fdinfo info;
        if (proc_pidfdinfo(pid, fds[i].proc_fd, PROC_PIDFDSOCKETINFO, &info, sizeof info) != sizeof info ||
            info.psi.soi_kind != SOCKINFO_TCP || info.psi.soi_family != AF_INET) continue;
        const struct tcp_sockinfo *tcp = &info.psi.soi_proto.pri_tcp;
        if (tcp->tcpsi_state == TSI_S_LISTEN &&
            ntohl(tcp->tcpsi_ini.insi_laddr.ina_46.i46a_addr4.s_addr) == INADDR_LOOPBACK &&
            ntohs((uint16_t)tcp->tcpsi_ini.insi_lport) == port) { found = 1; break; }
    }
    free(fds);
    return found;
}
static uint64_t footprint(pid_t pid) {
    struct rusage_info_v0 r;
    return proc_pid_rusage(pid,RUSAGE_INFO_V0,(rusage_info_t *)&r) ? 0 : r.ri_phys_footprint;
}
// The control port is chosen by the runtime. Never send credentials to a
// port merely because it appeared in a file. Include only attributable WebKit
// children (WebKit helpers have launchd as their direct parent).
static int sample(pid_t supervisor, pid_t pid, int port) {
    struct proc_bsdinfo info;
    if (pid <= 1 || supervisor <= 1 || port <= 1024 || port > 65535 ||
        proc_pidinfo(supervisor, PROC_PIDTBSDINFO, 0, &info, sizeof info) != sizeof info ||
        info.pbi_uid != getuid() || info.pbi_ppid != getppid() ||
        proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, sizeof info) != sizeof info ||
        info.pbi_uid != getuid() || info.pbi_ppid != supervisor ||
        strcmp(info.pbi_comm,"java") || !owns_listener(pid, port)) return 1;
    uint64_t total = footprint(pid);
    pid_t (*responsible)(pid_t) = dlsym(RTLD_DEFAULT, "responsibility_get_pid_responsible_for_pid");
    int mib[] = {CTL_KERN, KERN_PROC, KERN_PROC_UID, (int)getuid()};
    size_t size = 0;
    if (responsible && !sysctl(mib, 4, NULL, &size, NULL, 0)) {
        size += 128 * sizeof(struct kinfo_proc);
        struct kinfo_proc *table = calloc(1,size);
        if (table && !sysctl(mib, 4, table, &size, NULL, 0)) {
            for (size_t i=0; i<size/sizeof(*table); ++i) {
                struct extern_proc *p=&table[i].kp_proc;
                if (!strncmp(p->p_comm,"com.apple.WebKit",16) && responsible(p->p_pid)==pid)
                    total += footprint(p->p_pid);
            }
        }
        free(table);
    }
    printf("%llu\n", (unsigned long long)total);
    return 0;
}
static void finish(pid_t child) {
    if (waitpid(child,NULL,WNOHANG) != 0) return;
    kill(child,SIGTERM);
    for (int i=0;i<60;i++) {
        if (waitpid(child,NULL,WNOHANG) != 0) return;
        usleep(25000);
    }
    kill(child,SIGKILL);
    while (waitpid(child,NULL,0)<0 && errno==EINTR) {}
}
static int run(const char *launcher, const char *dir) {
    if (chdir(dir) || mkdir("state",0700) || mkfifo("auth",0600)) return 2;
    if (printf("%s\n",dir)<0 || fflush(stdout)) return 2;
    char line[16];
    if (!fgets(line,sizeof line,stdin) || strcmp(line,"go\n")) return 0;
    int events=kqueue();
    if (events<0) return 2;
    fcntl(events,F_SETFD,FD_CLOEXEC);
    pid_t pid=fork();
    if (!pid) {
        signal(SIGPIPE,SIG_DFL);
        int null=open("/dev/null",O_RDWR);
        if (null<0) _exit(2);
        for (int i=0;i<=2;i++) if (dup2(null,i)<0) _exit(2);
        close(null);
        char state[PATH_MAX];
        if (snprintf(state,sizeof state,"%s/state",dir)>=(int)sizeof state || setenv("APKSIM_HOME",state,1)) _exit(2);
        execl(launcher,launcher,"--headless","--no-network","--no-defaults","--no-relaunch-on-exit",
              "--no-autofill","--audio","off","--data-slots","beam",
              "--device","1080x2400px@420dpi","--jvm","-Djava.net.preferIPv4Stack=true",
              "--control","auto","--control-bind","127.0.0.1","--control-token-file","auth","app.apk",(char *)NULL);
        _exit(3);
    }
    if (pid<0) return 2;
    struct kevent watchers[2], event;
    EV_SET(watchers,STDIN_FILENO,EVFILT_READ,EV_ADD,0,0,NULL);
    EV_SET(watchers+1,pid,EVFILT_PROC,EV_ADD,NOTE_EXIT,0,NULL);
    if (!kevent(events,watchers,2,NULL,0,NULL) && printf("%d\n",pid)>0 && !fflush(stdout)) {
        while (kevent(events,NULL,0,&event,1,NULL)<0 && errno==EINTR) {}
    }
    close(events);
    finish(pid);
    return 0;
}
int main(int argc,char **argv) {
    if (argc==5 && !strcmp(argv[1],"--sample")) return sample(atoi(argv[2]),atoi(argv[3]),atoi(argv[4]));
    if (argc!=2 || *argv[1]!='/') return 1;
    umask(0077);
    signal(SIGPIPE,SIG_IGN);
    char tmp[PATH_MAX],dir[PATH_MAX];
    if (!confstr(_CS_DARWIN_USER_TEMP_DIR,tmp,sizeof tmp) ||
        snprintf(dir,sizeof dir,"%sroam-apk-XXXXXX",tmp)>=(int)sizeof dir ||
        strpbrk(dir," \t\r\n") || !mkdtemp(dir)) return 1;
    struct stat before,after;
    if (lstat(dir,&before)) return 2;
    int rc=run(argv[1],dir);
    if (chdir("/") || lstat(dir,&after) || before.st_dev!=after.st_dev || before.st_ino!=after.st_ino ||
        !S_ISDIR(after.st_mode) || after.st_uid!=getuid()) return 3;
    if (removefile(dir,NULL,REMOVEFILE_RECURSIVE)) return 3;
    return rc;
}
