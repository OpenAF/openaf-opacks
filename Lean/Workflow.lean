import Lean

namespace OpenAFWorkflow

abbrev Graph := List (List Nat)

def neighbors (graph : Graph) (job : Nat) : List Nat :=
  graph[job]?.getD []

-- Each round adds all jobs one edge away. A simple path in a graph
-- with n vertices has fewer than n edges.
def reachable (graph : Graph) (start : Nat) : List Nat :=
  (List.range graph.length).foldl
    (fun seen _ => (seen ++ seen.flatMap (neighbors graph)).eraseDups) [start]

def requiresDependency (graph : Graph) (job dependency : Nat) : Bool :=
  (neighbors graph job).any (fun next => (reachable graph next).contains dependency)

def acyclicDependencies (graph : Graph) : Bool :=
  (List.range graph.length).all (fun job => !requiresDependency graph job job)

end OpenAFWorkflow
