# Amber - build for QNX 8.0 (default) or natively on the host (HOST=1).
#
#   make check             every host-side check, no QNX needed: unit tests,
#                          the same under ASan+UBSan, crash points, a short
#                          fuzz run, the node and python tests
#   make demo              host stack plus dashboard with a live frontal crash
#                          (host/dev.sh --open)
#   make HOST=1            host build (macOS/Linux) of the portable programs
#   make HOST=1 test       run unit tests on the host
#   make HOST=1 SAN=1 test the unit tests under ASan+UBSan (build/host-san)
#   make HOST=1 SAN=1 fuzz-smoke      100k mutated records through the verifier
#   make HOST=1 fuzz-libfuzzer        libFuzzer build and run (clang with libFuzzer)
#   make                   QNX build for x86_64 (run inside the SDP environment,
#                          e.g. docker/build.sh); needs qcc
#   make ARCH=aarch64le    QNX build for aarch64 (programs only: there is no
#                          bootable aarch64 image)
#
# Extra compiler flags: CFLAGS_EXTRA (CI uses CFLAGS_EXTRA=-Werror).
#
# SPDX-License-Identifier: Apache-2.0

ARCH ?= x86_64
SAN  ?= 0
UNAME_S := $(shell uname -s)

ifeq ($(HOST),1)
  CC      := cc
  ifeq ($(SAN),1)
    OUT      := build/host-san
    SANFLAGS := -fsanitize=address,undefined -fno-sanitize-recover=all -fno-omit-frame-pointer
  else
    OUT      := build/host
    SANFLAGS :=
  endif
  CFLAGS  += -O2 -g -Wall -Wextra -std=gnu11 $(SANFLAGS)
  LDLIBS  := -lm -lpthread
  ifeq ($(UNAME_S),Linux)
    LDLIBS += -lrt
    # glibc marks write()/read() warn_unused_result, and gcc ignores a (void)
    # cast; the tests ignore them on purpose (torn files)
    TEST_CFLAGS := -Wno-unused-result
  endif
  PROGS   := vehicle-sim edr-recorder edr-verify mkrecords
else
  CC      := qcc -Vgcc_nto$(ARCH)
  OUT     := build/$(ARCH)
  CFLAGS  += -O2 -g -Wall -Wextra -std=gnu11 -D_QNX_SOURCE
  LDLIBS  := -lm -lsocket
  PROGS   := vehicle-sim edr-recorder edr-verify edr-mgr decoy-infotainment edr-ctl
endif

CFLAGS += -Isrc/common $(CFLAGS_EXTRA)

COMMON_SRC := $(wildcard src/common/*.c)
COMMON_OBJ := $(patsubst src/%.c,$(OUT)/obj/%.o,$(COMMON_SRC)) $(OUT)/obj/common/monocypher/monocypher.o

all: $(addprefix $(OUT)/,$(PROGS))

ifneq ($(HOST),1)
# A bare `make` on a machine without the SDP: say what to run instead.
all: | need-qcc
need-qcc:
	@command -v qcc >/dev/null 2>&1 || { \
	  echo "make: qcc not found. This builds Amber for QNX ($(ARCH)) and needs SDP 8.0:"; \
	  echo "  docker/build.sh ARCH=$(ARCH)     build inside the QNX build container"; \
	  echo "No QNX? Host-side targets:"; \
	  echo "  make check    every host test     make demo    run it with the dashboard"; \
	  echo "  make HOST=1   host build of vehicle-sim, edr-recorder, edr-verify, mkrecords"; \
	  exit 2; }
.PHONY: need-qcc
endif

$(OUT)/obj/%.o: src/%.c $(wildcard src/common/*.h)
	@mkdir -p $(dir $@)
	$(CC) $(CFLAGS) -c $< -o $@

# Third-party code: built without our warning flags, but with the sanitizers.
$(OUT)/obj/common/monocypher/monocypher.o: src/common/monocypher/monocypher.c
	@mkdir -p $(dir $@)
	$(CC) -O2 -std=gnu99 $(SANFLAGS) -c $< -o $@

$(OUT)/vehicle-sim: $(OUT)/obj/vehicle-sim/main.o $(COMMON_OBJ)
	$(CC) $(CFLAGS) $^ -o $@ $(LDLIBS)

# QNX: the recorder moves to its derived secpol type after set-up (-lsecpol)
$(OUT)/edr-recorder: $(OUT)/obj/edr-recorder/main.o $(COMMON_OBJ)
	$(CC) $(CFLAGS) $^ -o $@ $(LDLIBS) $(if $(filter 1,$(HOST)),,-lsecpol)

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
         test_verify_json test_crashpoints

$(OUT)/obj/tests/%.o: tests/%.c tests/check.h $(wildcard src/common/*.h)
	@mkdir -p $(dir $@)
	$(CC) $(CFLAGS) $(TEST_CFLAGS) -Itests -c $< -o $@

$(OUT)/tests/%: $(OUT)/obj/tests/%.o $(COMMON_OBJ)
	@mkdir -p $(dir $@)
	$(CC) $(CFLAGS) $^ -o $@ $(LDLIBS)

# Crash points: edr_store.c built with the EDR_FAULT hooks (test binary only).
FAULT_OBJ := $(filter-out $(OUT)/obj/common/edr_store.o,$(COMMON_OBJ)) $(OUT)/obj/common/edr_store_fault.o

$(OUT)/obj/common/edr_store_fault.o: src/common/edr_store.c $(wildcard src/common/*.h)
	@mkdir -p $(dir $@)
	$(CC) $(CFLAGS) -DEDR_FAULT -c $< -o $@

$(OUT)/tests/test_crashpoints: $(OUT)/obj/tests/test_crashpoints.o $(FAULT_OBJ)
	@mkdir -p $(dir $@)
	$(CC) $(CFLAGS) $^ -o $@ $(LDLIBS)

host-only = $(if $(filter 1,$(HOST)),,$(error $@ runs on the host: use make HOST=1 $@))

test: $(addprefix $(OUT)/tests/,$(TESTS))
	$(host-only)
	@set -e; for t in $^; do echo "== $$t"; ./$$t; done; echo "ALL TESTS PASSED"

# ---- fuzzing (host only) ----
# fuzz-smoke: the standalone driver (no libFuzzer runtime needed) replays a
# corpus of mkrecords records plus FUZZ_N mutations of it.
FUZZ_N ?= 100000
FUZZ_CORPUS := $(OUT)/fuzz-corpus

$(OUT)/fuzz_verify: tests/fuzz_verify.c tests/json_check.h $(COMMON_OBJ)
	$(CC) $(CFLAGS) $(TEST_CFLAGS) -Itests -DFUZZ_STANDALONE tests/fuzz_verify.c $(COMMON_OBJ) -o $@ $(LDLIBS)

fuzz-corpus: $(OUT)/mkrecords
	$(host-only)
	@rm -rf $(FUZZ_CORPUS) $(FUZZ_CORPUS).store && mkdir -p $(FUZZ_CORPUS)
	@$(OUT)/mkrecords $(FUZZ_CORPUS).store frontal rear-end >/dev/null
	@cp $(FUZZ_CORPUS).store/event_*.edr $(FUZZ_CORPUS)/
	@$(OUT)/mkrecords --forge-erase $(FUZZ_CORPUS).store 2 >/dev/null
	@for f in $(FUZZ_CORPUS).store/event_000002_*.edr; do cp $$f $(FUZZ_CORPUS)/forged_$$(basename $$f); done
	@rm -rf $(FUZZ_CORPUS).store

fuzz-smoke: $(OUT)/fuzz_verify fuzz-corpus
	$(host-only)
	./$(OUT)/fuzz_verify -n $(FUZZ_N) $(FUZZ_CORPUS)/*.edr

# fuzz-libfuzzer: needs clang with the libFuzzer runtime (Linux; Apple clang
# has none). Runs for FUZZ_TIME seconds.
FUZZ_CC   ?= clang
FUZZ_TIME ?= 60
fuzz-libfuzzer: fuzz-corpus
	$(host-only)
	@mkdir -p $(OUT)/libfuzzer
	$(FUZZ_CC) -g -O1 -std=gnu11 -fsanitize=fuzzer,address,undefined -fno-sanitize-recover=all \
	  -Isrc/common -Itests tests/fuzz_verify.c $(COMMON_SRC) src/common/monocypher/monocypher.c \
	  -o $(OUT)/libfuzzer/fuzz_verify $(LDLIBS)
	@mkdir -p $(OUT)/libfuzzer/corpus && cp $(FUZZ_CORPUS)/*.edr $(OUT)/libfuzzer/corpus/
	./$(OUT)/libfuzzer/fuzz_verify -max_total_time=$(FUZZ_TIME) \
	  $(OUT)/libfuzzer/corpus

# ---- everything that runs without QNX ----
CHECK_FUZZ_N ?= 4000
check:
	$(MAKE) HOST=1 SAN=0 all test
	$(MAKE) HOST=1 SAN=1 test
	$(MAKE) HOST=1 SAN=1 fuzz-smoke FUZZ_N=$(CHECK_FUZZ_N)
	node host/edr-reader/test-citations.mjs
	@set -e; for t in host/dashboard/js/test-*.mjs; do echo "== $$t"; node $$t; done
	python3 host/plug-pull/test_score.py
	bash host/qemu/test-plug-pull.sh
	@echo "make check: all passed"

# clang static analyzer on the portable code and the verifier; any finding fails
ANALYZE_CC ?= clang
analyze:
	$(ANALYZE_CC) --analyze -Xanalyzer -analyzer-output=text -Xanalyzer -analyzer-werror \
	  -std=gnu11 -Isrc/common src/common/*.c src/edr-verify/main.c

demo:
	host/dev.sh --open --fresh --dir build/host/demo

# Only compiler output. build/ also holds the VM directories (build/vm,
# build/vm-hardened: images, evidence disks, signing keys) and campaign
# results (build/plug-pull), which a clean must never delete.
clean:
	rm -rf build/host build/host-san build/x86_64 build/aarch64le

.PHONY: all test check analyze demo clean fuzz-smoke fuzz-corpus fuzz-libfuzzer
.SECONDARY:
