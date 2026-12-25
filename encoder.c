// Android EmulatorController writes to POSIX shared memory. Only JPEGs reach
// the Pi host. One mapping per live stream, inaccessible by other users,
// unlinked on the first frame. No filenames, saved pixels or network here.
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>
#include <turbojpeg.h>

#define CAPACITY (4 * 2048 * 2048)
static char name[30];
static void forget(void) {
    if (*name) { shm_unlink(name); *name = 0; }
}

int main(void) {
    signal(SIGPIPE, SIG_IGN);
    snprintf(name, sizeof name, "/rs%08x%08x%08x", arc4random(), arc4random(), arc4random());
    int fd = shm_open(name, O_CREAT | O_EXCL | O_RDWR, 0600);
    if (fd < 0) return 1;
    atexit(forget);
    if (ftruncate(fd, CAPACITY)) return 2;
    unsigned char *pixels = mmap(NULL, CAPACITY, PROT_READ, MAP_SHARED, fd, 0);
    close(fd);
    if (pixels == MAP_FAILED) return 3;
    tjhandle codec = tjInitCompress();
    if (!codec) return 4;
    unsigned char *jpg = NULL;
    unsigned long size = 0;
    unsigned char *copy = malloc(CAPACITY);
    if (!copy) return 5;
    puts(name); fflush(stdout);
    unsigned int w, h, quality;
    while (scanf("%u %u %u", &w, &h, &quality) == 3) {
        forget();
        if (!w || !h || w > 4096 || h > 4096 || w * h > CAPACITY / 4 || quality < 1 || quality > 100) return 6;
        // Don't race the emulator while encoding. Copy once, just the region drawn.
        memcpy(copy, pixels, w * h * 4);
        if (tjCompress2(codec, copy, (int)w, 0, (int)h, TJPF_RGBA, &jpg, &size,
                        TJSAMP_420, (int)quality, TJFLAG_FASTDCT) < 0 || size > (8U << 20)) return 7;
        uint32_t header = htonl((uint32_t)size);
        if (fwrite(&header, 1, 4, stdout) != 4 || fwrite(jpg, 1, size, stdout) != size || fflush(stdout)) break;
    }
    free(copy);
    tjFree(jpg);
    tjDestroy(codec);
    munmap(pixels, CAPACITY);
    return 0;
}
