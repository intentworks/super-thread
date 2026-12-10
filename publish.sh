#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -lt 2 ] || [ "$#" -gt 3 ]; then
    echo "Usage: $0 <source_branch> <commit_message> [target_branch]"
    exit 1
fi

SOURCE_BRANCH="$1"
MESSAGE="$2"
TARGET_BRANCH="${3:-$SOURCE_BRANCH}"

SOURCE_REF="refs/remotes/origin/$SOURCE_BRANCH"
TARGET_REF="refs/remotes/release/$TARGET_BRANCH"

# 拉取开发仓库指定分支
git fetch origin \
    "refs/heads/$SOURCE_BRANCH:$SOURCE_REF"

# 同步发布仓库状态
git fetch --prune release

# 获取待发布的代码快照
TREE=$(git rev-parse "${SOURCE_REF}^{tree}")

if git show-ref --verify --quiet "$TARGET_REF"; then
    PARENT=$(git rev-parse "$TARGET_REF")
    PARENT_TREE=$(git rev-parse "${PARENT}^{tree}")

    # 没有代码变化则跳过
    if [ "$TREE" = "$PARENT_TREE" ]; then
        echo "No changes to publish."
        exit 0
    fi

    # 继承发布仓库的提交历史
    COMMIT=$(git commit-tree "$TREE" -p "$PARENT" -m "$MESSAGE")
else
    # 首次发布，创建独立的根提交
    COMMIT=$(git commit-tree "$TREE" -m "$MESSAGE")
fi

# 推送到发布仓库
git push release "$COMMIT:refs/heads/$TARGET_BRANCH"

echo "Publish successful."
echo "Source: origin/$SOURCE_BRANCH"
echo "Target: release/$TARGET_BRANCH"
echo "Commit: $COMMIT"
echo "Message: $MESSAGE"

