# Amber build environment for QNX SDP 8.0 on macOS (Apple Silicon or Intel).
#
# QNX SDP 8.0 host tools only run on x86_64 Linux/Windows, so we build inside
# an x86_64 Ubuntu container (Rosetta on Apple Silicon). The SDP itself lives
# on the Mac at ~/qnx800 and is bind-mounted at the same path, following
# QNX's own approach: https://gitlab.com/qnx/projects/docker-mac
#
# SPDX-License-Identifier: Apache-2.0
FROM --platform=linux/amd64 ubuntu:22.04

ARG DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
        bash bc ca-certificates cpio curl file git locales make \
        openssh-client python3 rsync sudo unzip xz-utils zip \
        libgtk-3-0 libxtst6 libnss3 libasound2 \
    && locale-gen en_US.UTF-8 \
    && rm -rf /var/lib/apt/lists/*
ENV LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8

ARG USER_NAME=dev
ARG USER_ID=1000
ARG GROUP_ID=1000
ARG HOME_DIR=/home/dev
RUN (getent group ${GROUP_ID} || groupadd --gid ${GROUP_ID} hostgrp) \
    && useradd --uid ${USER_ID} --gid ${GROUP_ID} --no-create-home \
               --home-dir ${HOME_DIR} --shell /bin/bash ${USER_NAME} \
    && echo "${USER_NAME} ALL=(ALL) NOPASSWD:ALL" > /etc/sudoers.d/${USER_NAME}

USER ${USER_NAME}
ENV HOME=${HOME_DIR}
WORKDIR ${HOME_DIR}
CMD ["/bin/bash"]
