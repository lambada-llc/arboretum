#!/bin/bash
# build.sh — compile src/**/*.lamb and regenerate the test outputs
#
# Every step is an invocation of a tool from one of the submodules: the LambAda
# build tool knows about .lamb sources and expect tests, and the tree calculus
# runtime knows about DAGs. Nothing here is specific to this repository.
set -euo pipefail
cd "$(dirname "$0")"

# Use the pinned submodule rather than a published runtime. Its cache, beside
# it, keeps what reduction is already done: compiled sources, evaluated modules,
# and per-term results the expect tests are answered from.
export LAMBADA_TREE_CALCULUS="$PWD/submodules/tree-calculus"
export TREE_CALCULUS_RUNNER=eager
lambada="node submodules/lambada/bin/lambada.js"
dag="node submodules/tree-calculus/bin/dag.js"

# Compile each .lamb into a sibling .dag module, namespaced by its path; link
# them into src/.dag-bundle-linked, which what goes out to lambada below is cut
# from; canonicalize that into src/.dag-bundle-canonical; and evaluate the
# top-level expressions, recording results in the sources.
$lambada build --root src --out expect-test-out

# Take the compilers back out of the library they are part of, so that the
# lambada submodule ships what this repository just built from its source: the
# compiler of a whole file, which is what builds run; the compiler of one
# statement, and the one that also reports each expression's span, which is
# what an editor runs as it goes; and the prelude — compiled code refers to the
# combinator labels and leaves defining them to the module, which puts the
# prelude at the top of one, once. Everything above
# runs on that same compiler and prelude, so a broken one would brick the next
# build: extract, probe, and only then install.
#
# Cut from the linked modules, an export is numbered by a walk from its root
# and so depends only on what it is built from: an edit to a module it does
# not use leaves its bytes alone. Cut from the bundle, it would carry the
# spelling of whichever module happened to build a shared node first.
#
# Each definition goes out as written or evaluated, whichever leaves the file
# smaller (--smallest). Most are far smaller as written: a value unfolds the
# sharing its source keeps, and a whole compiler's comes to ten times its
# source. But one computed while it is built is, evaluated, only what was
# computed, without the program that computed it.
>&2 echo "Exporting compiler"
compiler=submodules/lambada/compiler
main="node submodules/tree-calculus/bin/main.js"
compilers="compile_file compile_to_dag compile_to_dag_with_spans"
# The compilers go out compressed, as dagz: nothing reads their names, only
# the program each one is.
for symbol in $compilers; do
  $dag extract --smallest --symbol "Lambada.$symbol" src/.dag-bundle-linked \
    | $dag compress > "$compiler/$symbol.dagz.new"
done

# The prelude goes out as the DAG lines it is, not as a tree that encodes them,
# so putting it in front of a chunk is concatenating a file.
$dag extract --smallest --symbol Lambada.prelude src/.dag-bundle-linked \
  | $main -dag -file /dev/stdin -string > "$compiler/prelude.dag.new"

# Probed together, the way a caller uses them: each compiler compiles `x = △`,
# and `x` is read back out of the module the prelude and that chunk make.
for symbol in $compilers; do
  probe=$( { cat "$compiler/prelude.dag.new"
             $main -dagz -file "$compiler/$symbol.dagz.new" -string 'x = △' -string
           } | $dag eval --symbol x --format term 2>/dev/null || true)
  if [ "$probe" != "△" ]; then
    rm -f "$compiler"/*.new
    >&2 echo "ERROR: the extracted $symbol and prelude do not compile 'x = △' to the leaf;"
    >&2 echo "       the shipped ones are left alone. Got: $probe"
    exit 1
  fi
done
for symbol in $compilers; do
  mv "$compiler/$symbol.dagz.new" "$compiler/$symbol.dagz"
done
mv "$compiler/prelude.dag.new" "$compiler/prelude.dag"
# And the runtime they were built and probed with, which is what runs them for
# anyone without a tree-calculus checkout: lambada ships the two together.
cp submodules/tree-calculus/bin/dag.js submodules/tree-calculus/bin/main.js \
  submodules/lambada/bin/tree-calculus/

# The compiler's statement splitting on its own. Nothing compiles with it, so
# there is nothing to probe: lambada holds its editor's splitting to it, which
# is what keeps an editor from compiling text the build never does — see the
# check that runs codemirror/scripts/statements-agree.mjs over src/.
$dag extract --smallest --symbol Lambada.statements src/.dag-bundle-linked \
  | $dag compress > "$compiler/statements.dagz"

# The compiler of one expression straight to its tree, prelude included: a
# single file that, with the tree calculus CLI alone, turns source into a
# program (`main.js -dagz -file compile.dagz -string '\x x' -ternary`). Nothing
# here runs on it, so a broken one bricks nothing; probed anyway, since what
# it is for is being downloaded on its own.
$dag extract --smallest --symbol Lambada.compile src/.dag-bundle-linked \
  | $dag compress > "$compiler/compile.dagz.new"
probe=$($main -dagz -file "$compiler/compile.dagz.new" -string '\x x' -ternary 2>/dev/null || true)
if [ "$probe" != "21100" ]; then
  rm -f "$compiler/compile.dagz.new"
  >&2 echo "ERROR: the extracted compile does not compile '\\x x' to the identity;"
  >&2 echo "       the shipped one is left alone. Got: $probe"
  exit 1
fi
mv "$compiler/compile.dagz.new" "$compiler/compile.dagz"

# The scopes lambada's codemirror demo offers, cut the same way. A root brings
# along what it is built from, so each file is self-contained.
>&2 echo "Exporting demo environments"
env_dags=submodules/lambada/codemirror/demo/env-dags
mkdir -p "$env_dags"

# Unqualified names are the root module. Internal names are left out, and
# private ones with them, since qualifying gives each a `:n` of its own: a
# public name brings along those it is built from, and on their own they are
# not even one thing each — files of one namespace number theirs alike.
$dag extract --smallest --matching '^([a-z]|(Bool|Pair|List|Fn|Nat|Snat|Option|String|Serialize|Map|Set)\.)[^:]*$' \
  src/.dag-bundle-linked > "$env_dags/basics.dag"

# What the demo's sample calls, and nothing else of Qr.
$dag extract --smallest --symbol Qr.create --symbol Qr.to_svg \
  src/.dag-bundle-linked > "$env_dags/qr.dag"
