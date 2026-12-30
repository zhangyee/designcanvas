# Publish DesignCanvas to npm

The [release workflow](../.github/workflows/release.yml) runs on a pushed version tag. It builds and tests the macOS package, audits the generated tarball and Skill archive, then hands the same tarball to the protected `alpha-release` job. The first release of `designcanvas-cli` uses the tag `v0.1.0`.

## Set up the GitHub release environment

Create the `alpha-release` [environment](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments) with a required reviewer. Under **Selected branches and tags**, add a **Tag** rule for `v*`.

## Stage the first release

1. Create a short-lived [npm granular access token](https://docs.npmjs.com/about-access-tokens/#about-stage-only-tokens) with **Read and write (stage only)** access for creating the unscoped package. Add it as the repository Actions secret `DESIGNCANVAS_NPM_STAGE_TOKEN`.
2. Set the repository Actions variable `DESIGNCANVAS_NPM_BOOTSTRAP` to `true` before pushing the first tag.

   ```sh
   git tag v0.1.0
   git push origin refs/tags/v0.1.0
   ```

3. When the build completes, download the `audited-alpha-v0.1.0` artifact. Complete the human checks for those exact files, including the macOS compatibility checks. Set `DESIGNCANVAS_ALPHA_RECEIPT_JSON` to the review receipt and `DESIGNCANVAS_ALPHA_RECEIPT_SHA256` to its SHA-256 in the `alpha-release` environment, then approve the GitHub job. The [receipt verifier](../scripts/check-release-gates.mjs) specifies the checks and fields. The workflow attaches the receipt to the public repository's run, so use evidence references that can be shared.
4. Open **Staged Packages** on npmjs.com, review `designcanvas-cli@0.1.0`, and approve it with 2FA. The GitHub job records the stage ID in its log. [npm staged publishing](https://docs.npmjs.com/staged-publishing/)

## Switch to Trusted Publishing

Once the first version is live, revoke the temporary npm token and delete the GitHub secret and the `DESIGNCANVAS_NPM_BOOTSTRAP` repository variable. Open the package's [Trusted Publishing settings](https://docs.npmjs.com/trusted-publishers/) and configure GitHub Actions.

| npm setting | Value |
| --- | --- |
| Organization or user | `zhangyee` |
| Repository | `designcanvas` |
| Workflow filename | `release.yml` |
| Environment | `alpha-release` |
| Allowed actions | Allow direct publish |

Set up the trust connection when the next release is ready to publish. npm expires a new connection if its first successful publish does not occur within two days. Update the package version and the matching runtime and Skill version pins before tagging. Each tag uses the same build, review and artifact verification process, then publishes through OIDC. [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/)
