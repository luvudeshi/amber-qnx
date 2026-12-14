# Amber - build for QNX 8.0 (default) or natively on the host (HOST=1).
#
#   make HOST=1            host build (macOS/Linux) of the portable programs
#   make HOST=1 test       run unit tests on the host
#   make ARCH=aarch64le    QNX build (run inside the SDP environment, e.g. docker/build.sh)
#   make ARCH=x86_64       QNX build for an x86_64 target
#
# SPDX-License-Identifier: Apache-2.0

ARCH ?= aarch64le

ifeq ($(HOST),1)
  CC      := cc
  OUT     := build/host
  CFLAGS  += -O2 -g -Wall -Wextra -std=gnu11
  LDLIBS  := -lm -lpthread
  PROGS   := vehicle-sim edr-recorder edr-verify mkrecords
else
  CC      := qcc -Vgcc_nto$(ARCH)
  OUT     := build/$(ARCH)
  CFLAGS  += -O2 -g -Wall -Wextra -std=gnu11 -D_QNX_SOURCE
  LDLIBS  := -lm -lsocket
  PROGS   := vehicle-sim edr-recorder edr-verify edr-mgr decoy-infotainment edr-ctl
endif

CFLAGS += -Isrc/common

COMMON_SRC := $(wildcard src/common/*.c)
COMMON_OBJ := $(patsubst src/%.c,$(OUT)/obj/%.o,$(COMMON_SRC)) $(OUT)/obj/common/monocypher/monocypher.o

all: $(addprefix $(OUT)/,$(PROGS))

$(OUT)/obj/%.o: src/%.c $(wildcard src/common/*.h)
	@mkdir -p $(dir $@)
	$(CC) $(CFLAGS) -c $< -o $@

$(OUT)/obj/common/monocypher/monocypher.o: src/common/monocypher/monocypher.c
	@mkdir -p $(dir $@)
	$(CC) -O2 -std=gnu99 -c $< -o $@

$(OUT)/vehicle-sim: $(OUT)/obj/vehicle-sim/main.o $(COMMON_OBJ)
	$(CC) $(CFLAGS) $^ -o $@ $(LDLIBS)

$(OUT)/edr-recorder: $(OUT)/obj/edr-recorder/main.o $(COMMON_OBJ)
	$(CC) $(CFLAGS) $^ -o $@ $(LDLIBS)

$(OUT)/edr-verify: $(OUT)/obj/edr-verify/main.o $(COMMON_OBJ)
	$(CC) $(CFLAGS) $^ -o $@ $(LDLIBS)

# QNX-only programs (resource manager, secpol, slogger2); not built with HOST=1
$(OUT)/edr-mgr: $(OUT)/obj/edr-mgr/main.o $(COMMON_OBJ)
	$(CC) $(CFLAGS) $^ -o $@ $(LDLIBS) -lsecpol -lslog2

$(OUT)/decoy-infotainment: $(OUT)/obj/decoy-infotainment/main.o
	$(CC) $(CFLAGS) $^ -o $@ $(LDLIBS) -lslog2

$(OUT)/edr-ctl: $(OUT)/obj/edr-ctl/main.o $(OUT)/obj/common/edr_record.o $(OUT)/obj/common/monocypher/monocypher.o
	$(CC) $(CFLAGS) $^ -o $@ $(LDLIBS)

$(OUT)/mkrecords: $(OUT)/obj/tools/mkrecords.o $(COMMON_OBJ)
	$(CC) $(CFLAGS) $^ -o $@ $(LDLIBS)

$(OUT)/obj/tools/%.o: tools/%.c $(wildcard src/common/*.h)
	@mkdir -p $(dir $@)
	$(CC) $(CFLAGS) -c $< -o $@

# The same targets by absolute path (scripts such as host/plug-pull/test_score.py
# ask for $(CURDIR)/build/host/edr-verify).
$(CURDIR)/$(OUT)/%: $(OUT)/% ;

# ---- tests (host only) ----
TESTS := test_ringbuf test_crash_detect test_record test_store test_pipeline test_trigger_matrix test_ticks \
         test_verify_json

$(OUT)/obj/tests/%.o: tests/%.c tests/check.h $(wildcard src/common/*.h)
	@mkdir -p $(dir $@)
	$(CC) $(CFLAGS) -Itests -c $< -o $@

$(OUT)/tests/%: $(OUT)/obj/tests/%.o $(COMMON_OBJ)
	@mkdir -p $(dir $@)
	$(CC) $(CFLAGS) $^ -o $@ $(LDLIBS)

test: $(addprefix $(OUT)/tests/,$(TESTS))
	@set -e; for t in $^; do echo "== $$t"; ./$$t; done; echo "ALL TESTS PASSED"

clean:
	rm -rf build

.PHONY: all test clean
.SECONDARY:
