// Three.js r187 - Node System

// global
diagnostic( off, derivative_uniformity );


// directives


// structs

struct OutputStruct {
	@location( 0 ) color: vec4<f32>
};
var<private> output : OutputStruct;

// uniforms
@binding( 1 ) @group( 1 ) var nodeUniform28 : texture_2d<f32>;
@binding( 2 ) @group( 1 ) var nodeUniform53_sampler : sampler;
@binding( 3 ) @group( 1 ) var nodeUniform53 : texture_2d<f32>;
@binding( 4 ) @group( 1 ) var nodeUniform63_sampler : sampler;
@binding( 5 ) @group( 1 ) var nodeUniform63 : texture_2d<f32>;
@binding( 6 ) @group( 1 ) var nodeUniform77_sampler : sampler;
@binding( 7 ) @group( 1 ) var nodeUniform77 : texture_cube<f32>;

struct objectStruct {
	nodeUniform0 : vec3<f32>,
	nodeUniform1 : f32,
	nodeUniform2 : f32,
	nodeUniform3 : f32,
	nodeUniform5 : mat3x3<f32>,
	nodeUniform6 : f32,
	nodeUniform7 : vec3<f32>,
	nodeUniform8 : f32,
	nodeUniform9 : f32,
	nodeUniform10 : f32,
	nodeUniform11 : f32,
	nodeUniform12 : vec3<f32>,
	nodeUniform13 : vec3<f32>,
	nodeUniform14 : f32,
	nodeUniform16 : mat4x4<f32>,
	nodeUniform20 : f32,
	nodeUniform21 : f32,
	nodeUniform23 : f32,
	nodeUniform24 : mat4x4<f32>,
	nodeUniform25 : f32,
	nodeUniform26 : f32,
	nodeUniform27 : f32,
	nodeUniform29 : mat3x3<f32>,
	nodeUniform30 : vec2<f32>,
	nodeUniform31 : f32,
	nodeUniform32 : mat4x4<f32>,
	nodeUniform33 : vec3<f32>,
	nodeUniform34 : vec3<f32>,
	nodeUniform35 : vec3<f32>,
	nodeUniform36 : vec3<f32>,
	nodeUniform37 : vec3<f32>,
	nodeUniform38 : vec3<f32>,
	nodeUniform39 : f32,
	nodeUniform40 : f32,
	nodeUniform41 : f32,
	nodeUniform42 : f32,
	nodeUniform43 : f32,
	nodeUniform44 : f32,
	nodeUniform45 : f32,
	nodeUniform47 : f32,
	nodeUniform48 : f32,
	nodeUniform49 : vec2<f32>,
	nodeUniform50 : vec2<f32>,
	nodeUniform51 : f32,
	nodeUniform52 : f32,
	nodeUniform54 : f32,
	nodeUniform55 : f32,
	nodeUniform56 : vec3<f32>,
	nodeUniform57 : f32,
	nodeUniform58 : f32,
	nodeUniform59 : vec3<f32>,
	nodeUniform60 : f32,
	nodeUniform61 : vec3<f32>,
	nodeUniform62 : f32,
	nodeUniform64 : f32,
	nodeUniform65 : vec3<f32>,
	nodeUniform66 : f32,
	nodeUniform67 : vec3<f32>,
	nodeUniform68 : vec3<f32>,
	nodeUniform69 : vec3<f32>,
	nodeUniform70 : f32,
	nodeUniform71 : f32,
	nodeUniform72 : f32,
	nodeUniform78 : mat4x4<f32>,
	nodeUniform80 : f32,
	nodeUniform81 : f32
};
@binding( 0 ) @group( 1 )
var<uniform> object : objectStruct;

struct renderStruct {
	nodeUniform22 : f32,
	nodeUniform18 : vec2<f32>,
	cameraProjectionMatrix : mat4x4<f32>,
	cameraViewMatrix : mat4x4<f32>,
	cameraWorldMatrix : mat4x4<f32>,
	nodeUniform75 : vec3<f32>,
	nodeUniform76 : vec3<f32>,
	nodeUniform73 : vec3<f32>,
	nodeUniform74 : vec3<f32>,
	cameraPosition : vec3<f32>,
	nodeUniform17 : vec2<f32>
};
@binding( 0 ) @group( 0 )
var<uniform> render : renderStruct;

// vars
var<private> DiffuseColor : vec4<f32>;
var<private> Metalness : f32;
var<private> Roughness : f32;
var<private> normalViewGeometry : vec3<f32>;
var<private> IOR : f32;
var<private> SpecularColor : vec3<f32>;
var<private> SpecularColorBlended : vec3<f32>;
var<private> SpecularF90 : f32;
var<private> DiffuseContribution : vec3<f32>;
var<private> Transmission : f32;
var<private> Thickness : f32;
var<private> AttenuationDistance : f32;
var<private> AttenuationColor : vec3<f32>;
var<private> EmissiveColor : vec3<f32>;
var<private> Output : vec4<f32>;
var<private> glassV : vec3<f32>;
var<private> glassScreenUVTrue : vec2<f32>;
var<private> NORMAL_normalView : vec3<f32>;
var<private> normalView : vec3<f32>;
var<private> normalWorld : vec3<f32>;
var<private> glassN : vec3<f32>;
var<private> glassModelScale : vec3<f32>;
var<private> glassThickU : vec3<f32>;
var<private> glassThickUS : f32;
var<private> glassThick : vec3<f32>;
var<private> glassThickS : f32;
var<private> glassThickMeasured : f32;
var<private> nodeVar0 : f32;
var<private> nodeVar1 : vec4<f32>;
var<private> nodeVar2 : f32;
var<private> nodeVar3 : vec3<f32>;
var<private> nodeVar4 : vec3<f32>;
var<private> nodeVar5 : vec3<f32>;
var<private> glassOffG : vec3<f32>;
var<private> glassIorG : f32;
var<private> glassLSeg : f32;
var<private> glassFLiq : f32;
var<private> glassFFoam : f32;
var<private> glassLLiq : f32;
var<private> glassLAir : f32;
var<private> glassLFoam : f32;
var<private> glassLiquidStart : f32;
var<private> nodeVar6 : f32;
var<private> glassDy1 : f32;
var<private> glassPW : vec3<f32>;
var<private> glassIGN : f32;
var<private> glassLiqBottom : f32;
var<private> glassFLiqB : f32;
var<private> glassFFoamB : f32;
var<private> liquidPreviousHeight : f32;
var<private> liquidNextHeight : f32;
var<private> nodeVar7 : f32;
var<private> nodeVar8 : f32;
var<private> nodeVar9 : f32;
var<private> nodeVar10 : f32;
var<private> nodeVar11 : f32;
var<private> nodeVar12 : f32;
var<private> nodeVar13 : f32;
var<private> nodeVar14 : f32;
var<private> nodeVar15 : f32;
var<private> nodeVar16 : f32;
var<private> nodeVar17 : f32;
var<private> nodeVar18 : f32;
var<private> nodeVar19 : f32;
var<private> nodeVar20 : f32;
var<private> nodeVar21 : f32;
var<private> nodeVar22 : f32;
var<private> nodeVar23 : f32;
var<private> nodeVar24 : f32;
var<private> nodeVar25 : f32;
var<private> nodeVar26 : f32;
var<private> nodeVar27 : f32;
var<private> nodeVar28 : f32;
var<private> nodeVar29 : vec3<f32>;
var<private> nodeVar30 : vec3<f32>;
var<private> glassUvG : vec2<f32>;
var<private> nodeVar31 : vec3<f32>;
var<private> nodeVar32 : vec3<f32>;
var<private> glassUvR : vec2<f32>;
var<private> nodeVar33 : vec3<f32>;
var<private> nodeVar34 : vec3<f32>;
var<private> glassUvB : vec2<f32>;
var<private> glassLod : f32;
var<private> nodeVar35 : vec2<f32>;
var<private> nodeVar36 : vec4<f32>;
var<private> nodeVar37 : vec2<f32>;
var<private> nodeVar38 : vec4<f32>;
var<private> nodeVar39 : vec2<f32>;
var<private> nodeVar40 : vec4<f32>;
var<private> glassAcc : vec3<f32>;
var<private> glassAccA : f32;
var<private> nodeVar41 : vec4<f32>;
var<private> nodeVar42 : vec4<f32>;
var<private> nodeVar43 : vec4<f32>;
var<private> nodeVar44 : vec4<f32>;
var<private> nodeVar45 : vec4<f32>;
var<private> nodeVar46 : vec4<f32>;
var<private> nodeVar47 : vec4<f32>;
var<private> nodeVar48 : vec4<f32>;
var<private> nodeVar49 : vec3<f32>;
var<private> nodeVar50 : f32;
var<private> glassT : vec3<f32>;
var<private> nodeVar51 : vec2<f32>;
var<private> glassFresnel : vec3<f32>;
var<private> glassBackdrop : vec4<f32>;
var<private> glassFoamA : f32;
var<private> glassScatter : vec3<f32>;
var<private> glassSigT : vec3<f32>;
var<private> nodeVar52 : f32;
var<private> nodeVar53 : f32;
var<private> glassT0 : f32;
var<private> glassLOut : f32;
var<private> glassDt : f32;
var<private> glassCosT : f32;
var<private> glassG : f32;
var<private> glassPhase : f32;
var<private> glassDs : f32;
var<private> glassTk : f32;
var<private> glassYk : f32;
var<private> nodeVar54 : vec3<f32>;
var<private> nodeVar55 : f32;
var<private> positionViewDirection : vec3<f32>;
var<private> nodeVar56 : vec2<f32>;
var<private> singleScatteringDielectric : vec3<f32>;
var<private> multiScatteringDielectric : vec3<f32>;
var<private> nodeVar57 : vec3<f32>;
var<private> directDiffuse : vec3<f32>;
var<private> directSpecular : vec3<f32>;
var<private> irradiance : vec3<f32>;
var<private> radiance : vec3<f32>;
var<private> nodeVar58 : vec4<f32>;
var<private> iblIrradiance : vec3<f32>;
var<private> nodeVar59 : vec4<f32>;
var<private> nodeVar60 : vec3<f32>;
var<private> indirectDiffuse : vec3<f32>;
var<private> singleScatteringMetallic : vec3<f32>;
var<private> multiScatteringMetallic : vec3<f32>;
var<private> nodeVar61 : vec3<f32>;
var<private> nodeVar62 : vec3<f32>;
var<private> indirectSpecular : vec3<f32>;
var<private> ambientOcclusion : f32;
var<private> totalDiffuse : vec3<f32>;
var<private> totalSpecular : vec3<f32>;
var<private> outgoingLight : vec3<f32>;

// codes
fn fn48 ( x : f32 ) -> i32 {

	var nodeVar0 : f32;

	nodeVar0 = x;

	return i32( floor( nodeVar0 ) );

}


fn fn65 ( t : f32 ) -> f32 {

	var nodeVar0 : f32;

	nodeVar0 = t;

	return ( ( ( nodeVar0 * nodeVar0 ) * nodeVar0 ) * ( ( nodeVar0 * ( ( nodeVar0 * 6.0 ) - 15.0 ) ) + 10.0 ) );

}


fn fn61 ( x : u32, k : i32 ) -> u32 {

	var nodeVar0 : i32;
	var nodeVar1 : u32;

	nodeVar0 = k;
	nodeVar1 = x;

	return ( ( nodeVar1 << u32( nodeVar0 ) ) | ( nodeVar1 >> u32( ( 32 - nodeVar0 ) ) ) );

}


fn fn63 ( a : u32, b : u32, c : u32 ) -> u32 {

	var nodeVar0 : u32;
	var nodeVar1 : u32;
	var nodeVar2 : u32;

	nodeVar0 = c;
	nodeVar1 = b;
	nodeVar2 = a;
	nodeVar0 = ( nodeVar0 ^ nodeVar1 );
	nodeVar0 = ( nodeVar0 - fn61( nodeVar1, 14 ) );
	nodeVar2 = ( nodeVar2 ^ nodeVar0 );
	nodeVar2 = ( nodeVar2 - fn61( nodeVar0, 11 ) );
	nodeVar1 = ( nodeVar1 ^ nodeVar2 );
	nodeVar1 = ( nodeVar1 - fn61( nodeVar2, 25 ) );
	nodeVar0 = ( nodeVar0 ^ nodeVar1 );
	nodeVar0 = ( nodeVar0 - fn61( nodeVar1, 16 ) );
	nodeVar2 = ( nodeVar2 ^ nodeVar0 );
	nodeVar2 = ( nodeVar2 - fn61( nodeVar0, 4 ) );
	nodeVar1 = ( nodeVar1 ^ nodeVar2 );
	nodeVar1 = ( nodeVar1 - fn61( nodeVar2, 14 ) );
	nodeVar0 = ( nodeVar0 ^ nodeVar1 );
	nodeVar0 = ( nodeVar0 - fn61( nodeVar1, 24 ) );

	return nodeVar0;

}


fn fn68 ( x : i32, y : i32, z : i32 ) -> u32 {

	var nodeVar0 : i32;
	var nodeVar1 : i32;
	var nodeVar2 : i32;
	var nodeVar3 : u32;
	var nodeVar4 : u32;
	var nodeVar5 : u32;
	var nodeVar6 : u32;

	nodeVar0 = z;
	nodeVar1 = y;
	nodeVar2 = x;
	nodeVar3 = 3u;
	nodeVar4 = 0u;
	nodeVar5 = 0u;
	nodeVar6 = 0u;
	nodeVar6 = ( ( 3735928559u + ( nodeVar3 << 2u ) ) + 13u );
	nodeVar5 = nodeVar6;
	nodeVar4 = nodeVar5;
	nodeVar4 = ( nodeVar4 + u32( nodeVar2 ) );
	nodeVar5 = ( nodeVar5 + u32( nodeVar1 ) );
	nodeVar6 = ( nodeVar6 + u32( nodeVar0 ) );

	return fn63( nodeVar4, nodeVar5, nodeVar6 );

}


fn fn72 ( x : i32, y : i32, z : i32 ) -> vec3<u32> {

	var nodeVar0 : i32;
	var nodeVar1 : i32;
	var nodeVar2 : i32;
	var nodeVar3 : u32;
	var nodeVar4 : vec3<u32>;

	nodeVar0 = z;
	nodeVar1 = y;
	nodeVar2 = x;
	nodeVar3 = fn68( nodeVar2, nodeVar1, nodeVar0 );
	nodeVar4 = vec3<u32>( 0u, 0u, 0u );
	nodeVar4.x = ( nodeVar3 & 255u );
	nodeVar4.y = ( ( nodeVar3 >> 8u ) & 255u );
	nodeVar4.z = ( ( nodeVar3 >> 16u ) & 255u );

	return nodeVar4;

}


fn fn46 ( b : bool, t : f32, f : f32 ) -> f32 {

	var nodeVar0 : f32;
	var nodeVar1 : f32;
	var nodeVar2 : bool;
	var nodeVar3 : f32;

	nodeVar0 = f;
	nodeVar1 = t;
	nodeVar2 = b;

	return select( nodeVar0, nodeVar1, nodeVar2 );

}


fn fn47 ( val : f32, b : bool ) -> f32 {

	var nodeVar0 : bool;
	var nodeVar1 : f32;
	var nodeVar2 : f32;

	nodeVar0 = b;
	nodeVar1 = val;

	return select( nodeVar1, ( - nodeVar1 ), nodeVar0 );

}


fn fn54 ( hash : u32, x : f32, y : f32, z : f32 ) -> f32 {

	var nodeVar0 : f32;
	var nodeVar1 : f32;
	var nodeVar2 : f32;
	var nodeVar3 : u32;
	var nodeVar4 : u32;
	var nodeVar5 : f32;
	var nodeVar6 : f32;

	nodeVar0 = z;
	nodeVar1 = y;
	nodeVar2 = x;
	nodeVar3 = hash;
	nodeVar4 = ( nodeVar3 & 15u );
	nodeVar5 = fn46( ( nodeVar4 < 8u ), nodeVar2, nodeVar1 );
	nodeVar6 = fn46( ( nodeVar4 < 4u ), nodeVar1, fn46( ( ( nodeVar4 == 12u ) || ( nodeVar4 == 14u ) ), nodeVar2, nodeVar0 ) );

	return ( fn47( nodeVar5, bool( ( nodeVar4 & 1u ) ) ) + fn47( nodeVar6, bool( ( nodeVar4 & 2u ) ) ) );

}


fn fn56 ( hash : vec3<u32>, x : f32, y : f32, z : f32 ) -> vec3<f32> {

	var nodeVar0 : f32;
	var nodeVar1 : f32;
	var nodeVar2 : f32;
	var nodeVar3 : vec3<u32>;

	nodeVar0 = z;
	nodeVar1 = y;
	nodeVar2 = x;
	nodeVar3 = hash;

	return vec3<f32>( fn54( nodeVar3.x, nodeVar2, nodeVar1, nodeVar0 ), fn54( nodeVar3.y, nodeVar2, nodeVar1, nodeVar0 ), fn54( nodeVar3.z, nodeVar2, nodeVar1, nodeVar0 ) );

}


fn fn52 ( v0 : vec3<f32>, v1 : vec3<f32>, v2 : vec3<f32>, v3 : vec3<f32>, v4 : vec3<f32>, v5 : vec3<f32>, v6 : vec3<f32>, v7 : vec3<f32>, s : f32, t : f32, r : f32 ) -> vec3<f32> {

	var nodeVar0 : f32;
	var nodeVar1 : f32;
	var nodeVar2 : f32;
	var nodeVar3 : vec3<f32>;
	var nodeVar4 : vec3<f32>;
	var nodeVar5 : vec3<f32>;
	var nodeVar6 : vec3<f32>;
	var nodeVar7 : vec3<f32>;
	var nodeVar8 : vec3<f32>;
	var nodeVar9 : vec3<f32>;
	var nodeVar10 : vec3<f32>;
	var nodeVar11 : f32;
	var nodeVar12 : f32;
	var nodeVar13 : f32;

	nodeVar0 = r;
	nodeVar1 = t;
	nodeVar2 = s;
	nodeVar3 = v7;
	nodeVar4 = v6;
	nodeVar5 = v5;
	nodeVar6 = v4;
	nodeVar7 = v3;
	nodeVar8 = v2;
	nodeVar9 = v1;
	nodeVar10 = v0;
	nodeVar11 = ( 1.0 - nodeVar2 );
	nodeVar12 = ( 1.0 - nodeVar1 );
	nodeVar13 = ( 1.0 - nodeVar0 );

	return ( ( vec3<f32>( nodeVar13 ) * ( ( vec3<f32>( nodeVar12 ) * ( ( nodeVar10 * vec3<f32>( nodeVar11 ) ) + ( nodeVar9 * vec3<f32>( nodeVar2 ) ) ) ) + ( vec3<f32>( nodeVar1 ) * ( ( nodeVar8 * vec3<f32>( nodeVar11 ) ) + ( nodeVar7 * vec3<f32>( nodeVar2 ) ) ) ) ) ) + ( vec3<f32>( nodeVar0 ) * ( ( vec3<f32>( nodeVar12 ) * ( ( nodeVar6 * vec3<f32>( nodeVar11 ) ) + ( nodeVar5 * vec3<f32>( nodeVar2 ) ) ) ) + ( vec3<f32>( nodeVar1 ) * ( ( nodeVar4 * vec3<f32>( nodeVar11 ) ) + ( nodeVar3 * vec3<f32>( nodeVar2 ) ) ) ) ) ) );

}


fn fn60 ( v : vec3<f32> ) -> vec3<f32> {

	var nodeVar0 : vec3<f32>;

	nodeVar0 = v;

	return ( vec3<f32>( 0.982 ) * nodeVar0 );

}


fn fn76 ( p : vec3<f32> ) -> vec3<f32> {

	var nodeVar0 : vec3<f32>;
	var nodeVar1 : i32;
	var nodeVar2 : i32;
	var nodeVar3 : i32;
	var nodeVar4 : f32;
	var nodeVar5 : f32;
	var nodeVar6 : f32;
	var nodeVar7 : f32;
	var nodeVar8 : f32;
	var nodeVar9 : f32;
	var nodeVar10 : f32;
	var nodeVar11 : f32;
	var nodeVar12 : f32;
	var nodeVar13 : vec3<f32>;

	nodeVar0 = p;
	nodeVar1 = 0;
	nodeVar2 = 0;
	nodeVar3 = 0;
	nodeVar4 = nodeVar0.x;
	nodeVar1 = fn48( nodeVar4 );
	nodeVar5 = ( nodeVar4 - f32( nodeVar1 ) );
	nodeVar6 = nodeVar0.y;
	nodeVar2 = fn48( nodeVar6 );
	nodeVar7 = ( nodeVar6 - f32( nodeVar2 ) );
	nodeVar8 = nodeVar0.z;
	nodeVar3 = fn48( nodeVar8 );
	nodeVar9 = ( nodeVar8 - f32( nodeVar3 ) );
	nodeVar10 = fn65( nodeVar5 );
	nodeVar11 = fn65( nodeVar7 );
	nodeVar12 = fn65( nodeVar9 );
	nodeVar13 = fn52( fn56( fn72( nodeVar1, nodeVar2, nodeVar3 ), nodeVar5, nodeVar7, nodeVar9 ), fn56( fn72( ( nodeVar1 + 1 ), nodeVar2, nodeVar3 ), ( nodeVar5 - 1.0 ), nodeVar7, nodeVar9 ), fn56( fn72( nodeVar1, ( nodeVar2 + 1 ), nodeVar3 ), nodeVar5, ( nodeVar7 - 1.0 ), nodeVar9 ), fn56( fn72( ( nodeVar1 + 1 ), ( nodeVar2 + 1 ), nodeVar3 ), ( nodeVar5 - 1.0 ), ( nodeVar7 - 1.0 ), nodeVar9 ), fn56( fn72( nodeVar1, nodeVar2, ( nodeVar3 + 1 ) ), nodeVar5, nodeVar7, ( nodeVar9 - 1.0 ) ), fn56( fn72( ( nodeVar1 + 1 ), nodeVar2, ( nodeVar3 + 1 ) ), ( nodeVar5 - 1.0 ), nodeVar7, ( nodeVar9 - 1.0 ) ), fn56( fn72( nodeVar1, ( nodeVar2 + 1 ), ( nodeVar3 + 1 ) ), nodeVar5, ( nodeVar7 - 1.0 ), ( nodeVar9 - 1.0 ) ), fn56( fn72( ( nodeVar1 + 1 ), ( nodeVar2 + 1 ), ( nodeVar3 + 1 ) ), ( nodeVar5 - 1.0 ), ( nodeVar7 - 1.0 ), ( nodeVar9 - 1.0 ) ), nodeVar10, nodeVar11, nodeVar12 );

	return fn60( nodeVar13 );

}


fn fn24 ( position : vec2<f32> ) -> f32 {

	


	return fract( ( 52.9829189 * fract( dot( position, vec2<f32>( 0.06711056, 0.00583715 ) ) ) ) );

}


fn fn110 ( alpha : f32, dotNL : f32, dotNV : f32 ) -> f32 {

	

	let nodeConst0 = ( alpha * alpha );

	return ( 0.5 / max( ( ( dotNL * sqrt( ( nodeConst0 + ( ( 1.0 - nodeConst0 ) * ( dotNV * dotNV ) ) ) ) ) + ( dotNV * sqrt( ( nodeConst0 + ( ( 1.0 - nodeConst0 ) * ( dotNL * dotNL ) ) ) ) ) ), 0.000001 ) );

}


fn fn112 ( alpha : f32, dotNH : f32 ) -> f32 {

	

	let nodeConst0 = ( alpha * alpha );
	let nodeConst1 = ( 1.0 - ( ( dotNH * dotNH ) * ( 1.0 - nodeConst0 ) ) );

	return ( ( nodeConst0 / ( nodeConst1 * nodeConst1 ) ) * 0.3183098861837907 );

}




@fragment
fn main( @location( 0 ) v_positionView : vec3<f32>,
	@location( 1 ) v_normalViewGeometry : vec3<f32>,
	@location( 2 ) v_positionWorld : vec3<f32>,
	@location( 3 ) v_positionViewDirection : vec3<f32>,
	@builtin( position ) fragCoord : vec4<f32> ) -> OutputStruct {

	// flow
	// code

	DiffuseColor = vec4<f32>( object.nodeUniform0, 1.0 );
	DiffuseColor.w = ( DiffuseColor.w * object.nodeUniform1 );
	DiffuseColor.w = 1.0;
	Metalness = object.nodeUniform2;
	normalViewGeometry = normalize( v_normalViewGeometry );
	let nodeConst0 = max( abs( dpdx( normalViewGeometry ) ), abs( - dpdy( normalViewGeometry ) ) );
	Roughness = min( ( max( object.nodeUniform3, 0.045 ) + max( max( nodeConst0.x, nodeConst0.y ), nodeConst0.z ) ), 1.0 );
	IOR = object.nodeUniform6;
	let nodeConst1 = ( ( IOR - 1.0 ) / ( IOR + 1.0 ) );
	SpecularColor = ( min( ( vec3<f32>( ( nodeConst1 * nodeConst1 ) ) * object.nodeUniform7 ), vec3<f32>( 1.0, 1.0, 1.0 ) ) * vec3<f32>( object.nodeUniform8 ) );
	SpecularColorBlended = mix( SpecularColor, DiffuseColor.xyz, Metalness );
	SpecularF90 = mix( object.nodeUniform8, 1.0, Metalness );
	DiffuseContribution = ( DiffuseColor.xyz * vec3<f32>( ( 1.0 - object.nodeUniform2 ) ) );
	Transmission = object.nodeUniform9;
	Thickness = object.nodeUniform10;
	AttenuationDistance = object.nodeUniform11;
	AttenuationColor = object.nodeUniform12;
	EmissiveColor = ( object.nodeUniform13 * vec3<f32>( object.nodeUniform14 ) );
	glassV = normalize( ( render.cameraPosition - v_positionWorld ) );
	glassScreenUVTrue = ( ( fragCoord.xy / render.nodeUniform17 ) - render.nodeUniform18 );
	NORMAL_normalView = normalViewGeometry;
	normalView = NORMAL_normalView;
	normalWorld = normalize( ( vec4<f32>( normalView, 0.0 ) * render.cameraViewMatrix ).xyz );
	glassN = normalWorld;

	if ( ( object.nodeUniform20 > 0.0 ) ) {

		glassN = normalize( ( glassN + ( ( ( fn76( ( ( v_positionWorld * vec3<f32>( object.nodeUniform21 ) ) + vec3<f32>( 0.0, ( render.nodeUniform22 * object.nodeUniform23 ), 0.0 ) ) ) * vec3<f32>( 1.0 ) ) + vec3<f32>( 0.0 ) ) * vec3<f32>( object.nodeUniform20 ) ) ) );
		

	}

	glassModelScale = vec3<f32>( length( ( object.nodeUniform24 * vec4<f32>( 1.0, 0.0, 0.0, 0.0 ) ).xyz ), length( ( object.nodeUniform24 * vec4<f32>( 0.0, 1.0, 0.0, 0.0 ) ).xyz ), length( ( object.nodeUniform24 * vec4<f32>( 0.0, 0.0, 1.0, 0.0 ) ).xyz ) );
	glassThickU = ( glassModelScale * vec3<f32>( object.nodeUniform25 ) );
	glassThickUS = ( object.nodeUniform25 * max( glassModelScale.x, max( glassModelScale.y, glassModelScale.z ) ) );
	glassThick = glassThickU;
	glassThickS = glassThickUS;
	glassThickMeasured = 0.0;
	nodeVar1 = textureLoad( nodeUniform28, vec2<i32>( ( object.nodeUniform29 * vec3<f32>( vec2<f32>( vec2<i32>( clamp( floor( ( glassScreenUVTrue * object.nodeUniform30 ) ), vec2<f32>( 0.0, 0.0 ), ( object.nodeUniform30 - vec2<f32>( 1.0 ) ) ) ) ), 1.0 ) ).xy ), u32( 0u ) );
	let nodeConst2 = ( ( ( object.nodeUniform26 > 0.5 ) && ( object.nodeUniform27 > 0.5 ) ) && ( nodeVar1.x > 0.0 ) );

	if ( nodeConst2 ) {

		nodeVar0 = 1.0;

	} else {

		nodeVar0 = 0.0;

	}

	glassThickMeasured = nodeVar0;

	if ( nodeConst2 ) {

		let nodeConst3 = min( max( ( nodeVar1.x - length( v_positionView ) ), 0.0 ), ( glassThickUS * 4.0 ) );
		nodeVar2 = nodeConst3;

	} else {

		nodeVar2 = glassThickUS;

	}

	glassThickS = nodeVar2;

	if ( nodeConst2 ) {

		let nodeConst3 = min( max( ( nodeVar1.x - length( v_positionView ) ), 0.0 ), ( glassThickUS * 4.0 ) );
		nodeVar3 = vec3<f32>( nodeConst3 );

	} else {

		nodeVar3 = glassThickU;

	}

	glassThick = nodeVar3;
	nodeVar4 = refract( ( - glassV ), glassN, ( 1.0 / IOR ) );

	if ( ( dot( nodeVar4, nodeVar4 ) < 1e-8 ) ) {

		nodeVar5 = ( - glassN );

	} else {

		nodeVar5 = nodeVar4;

	}

	glassOffG = ( normalize( nodeVar5 ) * glassThick );
	glassIorG = IOR;
	glassLSeg = length( glassOffG );
	glassFLiq = 0.0;
	glassFFoam = 0.0;
	glassLLiq = 0.0;
	glassLAir = 0.0;
	glassLFoam = 0.0;
	glassLiquidStart = 0.0;
	let nodeConst4 = ( object.nodeUniform31 > 0.5 );

	if ( nodeConst4 ) {

		let nodeConst5 = ( ( object.nodeUniform32 * vec4<f32>( v_positionWorld, 1.0 ) ).xyz + ( object.nodeUniform32 * vec4<f32>( glassOffG, 0.0 ) ).xyz );
		let nodeConst6 = ( nodeConst5 - object.nodeUniform34 );
		let nodeConst7 = dot( nodeConst6, object.nodeUniform35 );
		let nodeConst8 = dot( nodeConst6, object.nodeUniform38 );
		let nodeConst9 = ( ( object.nodeUniform32 * vec4<f32>( v_positionWorld, 1.0 ) ).xyz - object.nodeUniform34 );
		let nodeConst10 = dot( nodeConst9, object.nodeUniform35 );
		let nodeConst11 = dot( nodeConst9, object.nodeUniform38 );
		nodeVar6 = ( ( dot( nodeConst5, object.nodeUniform33 ) - ( ( ( sin( ( nodeConst7 * object.nodeUniform36.x ) ) * object.nodeUniform37.x ) + ( sin( ( nodeConst8 * object.nodeUniform36.y ) ) * object.nodeUniform37.y ) ) + ( sin( ( ( ( nodeConst7 + nodeConst8 ) * 0.7071067811865476 ) * object.nodeUniform36.z ) ) * object.nodeUniform37.z ) ) ) - ( dot( ( object.nodeUniform32 * vec4<f32>( v_positionWorld, 1.0 ) ).xyz, object.nodeUniform33 ) - ( ( ( sin( ( nodeConst10 * object.nodeUniform36.x ) ) * object.nodeUniform37.x ) + ( sin( ( nodeConst11 * object.nodeUniform36.y ) ) * object.nodeUniform37.y ) ) + ( sin( ( ( ( nodeConst10 + nodeConst11 ) * 0.7071067811865476 ) * object.nodeUniform36.z ) ) * object.nodeUniform37.z ) ) ) );

	} else {

		nodeVar6 = glassOffG.y;

	}

	glassDy1 = nodeVar6;
	glassPW = v_positionWorld;
	glassIGN = fn24( fragCoord.xy );
	let nodeConst12 = ( object.nodeUniform39 > 0.5 );

	if ( nodeConst12 ) {

		let nodeConst13 = ( v_positionWorld.xz + ( glassOffG.xz * vec2<f32>( 0.5 ) ) );
		glassLiqBottom = ( object.nodeUniform40 + ( object.nodeUniform41 * dot( nodeConst13, nodeConst13 ) ) );
		let nodeConst14 = ( v_positionWorld.y + glassOffG.y );
		let nodeConst15 = min( v_positionWorld.y, nodeConst14 );
		let nodeConst16 = max( ( max( v_positionWorld.y, nodeConst14 ) - nodeConst15 ), 0.000001 );
		glassFLiqB = ( clamp( ( ( object.nodeUniform42 - nodeConst15 ) / nodeConst16 ), 0.0, 1.0 ) - clamp( ( ( glassLiqBottom - nodeConst15 ) / nodeConst16 ), 0.0, 1.0 ) );
		let nodeConst17 = ( object.nodeUniform42 - object.nodeUniform43 );
		glassFFoamB = ( clamp( ( ( object.nodeUniform42 - nodeConst15 ) / nodeConst16 ), 0.0, 1.0 ) - clamp( ( ( max( nodeConst17, glassLiqBottom ) - nodeConst15 ) / nodeConst16 ), 0.0, 1.0 ) );

		if ( nodeConst4 ) {

			glassFLiqB = 0.0;
			glassFFoamB = 0.0;
			glassLiquidStart = 1.0;
			let nodeConst18 = ( ( object.nodeUniform32 * vec4<f32>( v_positionWorld, 1.0 ) ).xyz - object.nodeUniform34 );
			let nodeConst19 = dot( nodeConst18, object.nodeUniform35 );
			let nodeConst20 = dot( nodeConst18, object.nodeUniform38 );
			liquidPreviousHeight = ( dot( ( object.nodeUniform32 * vec4<f32>( v_positionWorld, 1.0 ) ).xyz, object.nodeUniform33 ) - ( ( ( sin( ( nodeConst19 * object.nodeUniform36.x ) ) * object.nodeUniform37.x ) + ( sin( ( nodeConst20 * object.nodeUniform36.y ) ) * object.nodeUniform37.y ) ) + ( sin( ( ( ( nodeConst19 + nodeConst20 ) * 0.7071067811865476 ) * object.nodeUniform36.z ) ) * object.nodeUniform37.z ) ) );

			for ( var i : i32 = 0; i < 6; i ++ ) {

				let nodeConst21 = ( f32( i ) / 6.0 );
				let nodeConst22 = ( ( object.nodeUniform32 * vec4<f32>( v_positionWorld, 1.0 ) ).xyz + ( ( object.nodeUniform32 * vec4<f32>( glassOffG, 0.0 ) ).xyz * vec3<f32>( ( nodeConst21 + 0.16666666666666666 ) ) ) );
				let nodeConst23 = ( nodeConst22 - object.nodeUniform34 );
				let nodeConst24 = dot( nodeConst23, object.nodeUniform35 );
				let nodeConst25 = dot( nodeConst23, object.nodeUniform38 );
				liquidNextHeight = ( dot( nodeConst22, object.nodeUniform33 ) - ( ( ( sin( ( nodeConst24 * object.nodeUniform36.x ) ) * object.nodeUniform37.x ) + ( sin( ( nodeConst25 * object.nodeUniform36.y ) ) * object.nodeUniform37.y ) ) + ( sin( ( ( ( nodeConst24 + nodeConst25 ) * 0.7071067811865476 ) * object.nodeUniform36.z ) ) * object.nodeUniform37.z ) ) );
				let nodeConst26 = ( liquidNextHeight - liquidPreviousHeight );

				if ( ( abs( nodeConst26 ) < 0.000001 ) ) {


					if ( ( liquidPreviousHeight <= object.nodeUniform42 ) ) {

						nodeVar9 = 1.0;

					} else {

						nodeVar9 = 0.0;

					}

					nodeVar8 = nodeVar9;

				} else {


					if ( ( nodeConst26 > 0.0 ) ) {


						if ( ( abs( nodeConst26 ) < 0.000001 ) ) {

							nodeVar11 = 0.000001;

						} else {

							nodeVar11 = nodeConst26;

						}

						let nodeConst27 = clamp( ( ( object.nodeUniform42 - liquidPreviousHeight ) / nodeVar11 ), 0.0, 1.0 );
						nodeVar10 = nodeConst27;

					} else {

						nodeVar10 = 1.0;

					}

					nodeVar8 = nodeVar10;

				}

				let nodeConst28 = ( - ( object.nodeUniform32 * vec4<f32>( glassOffG, 0.0 ) ).xyz.y );

				if ( ( abs( nodeConst28 ) < 0.000001 ) ) {

					let nodeConst29 = ( - ( object.nodeUniform32 * vec4<f32>( v_positionWorld, 1.0 ) ).xyz.y );
					let nodeConst30 = ( ( object.nodeUniform32 * vec4<f32>( v_positionWorld, 1.0 ) ).xyz.xz + ( ( object.nodeUniform32 * vec4<f32>( glassOffG, 0.0 ) ).xyz.xz * vec2<f32>( 0.5 ) ) );
					let nodeConst31 = ( - ( object.nodeUniform40 + ( object.nodeUniform41 * dot( nodeConst30, nodeConst30 ) ) ) );

					if ( ( nodeConst29 <= nodeConst31 ) ) {

						nodeVar13 = 1.0;

					} else {

						nodeVar13 = 0.0;

					}

					nodeVar12 = nodeVar13;

				} else {


					if ( ( nodeConst28 > 0.0 ) ) {

						let nodeConst30 = ( ( object.nodeUniform32 * vec4<f32>( v_positionWorld, 1.0 ) ).xyz.xz + ( ( object.nodeUniform32 * vec4<f32>( glassOffG, 0.0 ) ).xyz.xz * vec2<f32>( 0.5 ) ) );
						let nodeConst31 = ( - ( object.nodeUniform40 + ( object.nodeUniform41 * dot( nodeConst30, nodeConst30 ) ) ) );
						let nodeConst29 = ( - ( object.nodeUniform32 * vec4<f32>( v_positionWorld, 1.0 ) ).xyz.y );

						if ( ( abs( nodeConst28 ) < 0.000001 ) ) {

							nodeVar15 = 0.000001;

						} else {

							nodeVar15 = nodeConst28;

						}

						let nodeConst32 = clamp( ( ( nodeConst31 - nodeConst29 ) / nodeVar15 ), 0.0, 1.0 );
						nodeVar14 = nodeConst32;

					} else {

						nodeVar14 = 1.0;

					}

					nodeVar12 = nodeVar14;

				}

				let nodeConst33 = min( ( nodeConst21 + ( nodeVar8 / 6.0 ) ), nodeVar12 );

				if ( ( abs( nodeConst26 ) < 0.000001 ) ) {

					nodeVar16 = 0.0;

				} else {


					if ( ( nodeConst26 > 0.0 ) ) {

						nodeVar17 = 0.0;

					} else {


						if ( ( abs( nodeConst26 ) < 0.000001 ) ) {

							nodeVar18 = 0.000001;

						} else {

							nodeVar18 = nodeConst26;

						}

						let nodeConst27 = clamp( ( ( object.nodeUniform42 - liquidPreviousHeight ) / nodeVar18 ), 0.0, 1.0 );
						nodeVar17 = nodeConst27;

					}

					nodeVar16 = nodeVar17;

				}


				if ( ( abs( nodeConst28 ) < 0.000001 ) ) {

					nodeVar19 = 0.0;

				} else {


					if ( ( nodeConst28 > 0.0 ) ) {

						nodeVar20 = 0.0;

					} else {

						let nodeConst30 = ( ( object.nodeUniform32 * vec4<f32>( v_positionWorld, 1.0 ) ).xyz.xz + ( ( object.nodeUniform32 * vec4<f32>( glassOffG, 0.0 ) ).xyz.xz * vec2<f32>( 0.5 ) ) );
						let nodeConst31 = ( - ( object.nodeUniform40 + ( object.nodeUniform41 * dot( nodeConst30, nodeConst30 ) ) ) );
						let nodeConst29 = ( - ( object.nodeUniform32 * vec4<f32>( v_positionWorld, 1.0 ) ).xyz.y );

						if ( ( abs( nodeConst28 ) < 0.000001 ) ) {

							nodeVar21 = 0.000001;

						} else {

							nodeVar21 = nodeConst28;

						}

						let nodeConst32 = clamp( ( ( nodeConst31 - nodeConst29 ) / nodeVar21 ), 0.0, 1.0 );
						nodeVar20 = nodeConst32;

					}

					nodeVar19 = nodeVar20;

				}

				let nodeConst34 = max( ( nodeConst21 + ( nodeVar16 / 6.0 ) ), nodeVar19 );
				let nodeConst35 = max( ( nodeConst33 - nodeConst34 ), 0.0 );

				if ( ( nodeConst35 > 0.0 ) ) {

					nodeVar7 = nodeConst34;

				} else {

					nodeVar7 = 1.0;

				}

				glassLiquidStart = min( glassLiquidStart, nodeVar7 );
				glassFLiqB = ( glassFLiqB + nodeConst35 );
				let nodeConst36 = ( - nodeConst26 );

				if ( ( abs( nodeConst36 ) < 0.000001 ) ) {

					let nodeConst37 = ( - liquidPreviousHeight );
					let nodeConst38 = ( - nodeConst17 );

					if ( ( nodeConst37 <= nodeConst38 ) ) {

						nodeVar23 = 1.0;

					} else {

						nodeVar23 = 0.0;

					}

					nodeVar22 = nodeVar23;

				} else {


					if ( ( nodeConst36 > 0.0 ) ) {

						let nodeConst38 = ( - nodeConst17 );
						let nodeConst37 = ( - liquidPreviousHeight );

						if ( ( abs( nodeConst36 ) < 0.000001 ) ) {

							nodeVar25 = 0.000001;

						} else {

							nodeVar25 = nodeConst36;

						}

						let nodeConst39 = clamp( ( ( nodeConst38 - nodeConst37 ) / nodeVar25 ), 0.0, 1.0 );
						nodeVar24 = nodeConst39;

					} else {

						nodeVar24 = 1.0;

					}

					nodeVar22 = nodeVar24;

				}


				if ( ( abs( nodeConst36 ) < 0.000001 ) ) {

					nodeVar26 = 0.0;

				} else {


					if ( ( nodeConst36 > 0.0 ) ) {

						nodeVar27 = 0.0;

					} else {

						let nodeConst38 = ( - nodeConst17 );
						let nodeConst37 = ( - liquidPreviousHeight );

						if ( ( abs( nodeConst36 ) < 0.000001 ) ) {

							nodeVar28 = 0.000001;

						} else {

							nodeVar28 = nodeConst36;

						}

						let nodeConst39 = clamp( ( ( nodeConst38 - nodeConst37 ) / nodeVar28 ), 0.0, 1.0 );
						nodeVar27 = nodeConst39;

					}

					nodeVar26 = nodeVar27;

				}

				glassFFoamB = ( glassFFoamB + max( ( min( nodeConst33, ( nodeConst21 + ( nodeVar22 / 6.0 ) ) ) - max( nodeConst34, ( nodeConst21 + ( nodeVar26 / 6.0 ) ) ) ), 0.0 ) );
				liquidPreviousHeight = liquidNextHeight;

			}

			

		}

		glassFLiq = glassFLiqB;
		glassFFoam = glassFFoamB;
		glassLLiq = ( glassLSeg * glassFLiqB );
		glassLAir = ( glassLSeg * ( 1.0 - glassFLiqB ) );
		glassLFoam = ( glassLSeg * glassFFoamB );
		glassIorG = mix( object.nodeUniform44, object.nodeUniform45, glassFLiqB );
		nodeVar29 = refract( ( - glassV ), glassN, ( 1.0 / glassIorG ) );

		if ( ( dot( nodeVar29, nodeVar29 ) < 1e-8 ) ) {

			nodeVar30 = ( - glassN );

		} else {

			nodeVar30 = nodeVar29;

		}

		glassOffG = ( normalize( nodeVar30 ) * glassThick );
		

	}

	let nodeConst40 = ( render.cameraProjectionMatrix * ( render.cameraViewMatrix * vec4<f32>( ( v_positionWorld + glassOffG ), 1.0 ) ) );
	let nodeConst41 = ( ( ( nodeConst40.xy / vec2<f32>( nodeConst40.w ) ) * vec2<f32>( 0.5 ) ) + vec2<f32>( 0.5 ) );
	let nodeConst42 = ( vec2<f32>( nodeConst41.x, ( 1.0 - nodeConst41.y ) ) - render.nodeUniform18 );
	glassUvG = clamp( mix( glassScreenUVTrue, nodeConst42, clamp( ( min( min( nodeConst42.x, nodeConst42.y ), min( ( 1.0 - nodeConst42.x ), ( 1.0 - nodeConst42.y ) ) ) / max( object.nodeUniform47, 0.0001 ) ), 0.0, 1.0 ) ), vec2<f32>( 0.0, 0.0 ), vec2<f32>( 1.0, 1.0 ) );
	let nodeConst43 = ( ( ( glassIorG - 1.0 ) * object.nodeUniform48 ) * 0.025 );
	nodeVar31 = refract( ( - glassV ), glassN, ( 1.0 / max( ( glassIorG - nodeConst43 ), 1.0 ) ) );

	if ( ( dot( nodeVar31, nodeVar31 ) < 1e-8 ) ) {

		nodeVar32 = ( - glassN );

	} else {

		nodeVar32 = nodeVar31;

	}

	let nodeConst44 = ( render.cameraProjectionMatrix * ( render.cameraViewMatrix * vec4<f32>( ( v_positionWorld + ( normalize( nodeVar32 ) * glassThick ) ), 1.0 ) ) );
	let nodeConst45 = ( ( ( nodeConst44.xy / vec2<f32>( nodeConst44.w ) ) * vec2<f32>( 0.5 ) ) + vec2<f32>( 0.5 ) );
	let nodeConst46 = ( vec2<f32>( nodeConst45.x, ( 1.0 - nodeConst45.y ) ) - render.nodeUniform18 );
	glassUvR = clamp( mix( glassScreenUVTrue, nodeConst46, clamp( ( min( min( nodeConst46.x, nodeConst46.y ), min( ( 1.0 - nodeConst46.x ), ( 1.0 - nodeConst46.y ) ) ) / max( object.nodeUniform47, 0.0001 ) ), 0.0, 1.0 ) ), vec2<f32>( 0.0, 0.0 ), vec2<f32>( 1.0, 1.0 ) );
	nodeVar33 = refract( ( - glassV ), glassN, ( 1.0 / ( glassIorG + nodeConst43 ) ) );

	if ( ( dot( nodeVar33, nodeVar33 ) < 1e-8 ) ) {

		nodeVar34 = ( - glassN );

	} else {

		nodeVar34 = nodeVar33;

	}

	let nodeConst47 = ( render.cameraProjectionMatrix * ( render.cameraViewMatrix * vec4<f32>( ( v_positionWorld + ( normalize( nodeVar34 ) * glassThick ) ), 1.0 ) ) );
	let nodeConst48 = ( ( ( nodeConst47.xy / vec2<f32>( nodeConst47.w ) ) * vec2<f32>( 0.5 ) ) + vec2<f32>( 0.5 ) );
	let nodeConst49 = ( vec2<f32>( nodeConst48.x, ( 1.0 - nodeConst48.y ) ) - render.nodeUniform18 );
	glassUvB = clamp( mix( glassScreenUVTrue, nodeConst49, clamp( ( min( min( nodeConst49.x, nodeConst49.y ), min( ( 1.0 - nodeConst49.x ), ( 1.0 - nodeConst49.y ) ) ) / max( object.nodeUniform47, 0.0001 ) ), 0.0, 1.0 ) ), vec2<f32>( 0.0, 0.0 ), vec2<f32>( 1.0, 1.0 ) );
	let nodeConst50 = max( length( ( dpdx( glassUvG ) * object.nodeUniform49 ) ), length( ( - dpdy( glassUvG ) * object.nodeUniform49 ) ) );
	glassLod = clamp( max( log2( max( nodeConst50, 1.0 ) ), ( ( ( object.nodeUniform3 * clamp( ( ( IOR * 2.0 ) - 2.0 ), 0.0, 1.0 ) ) * log2( object.nodeUniform50.x ) ) + log2( ( object.nodeUniform49.x / object.nodeUniform50.x ) ) ) ), 0.0, ( object.nodeUniform51 - 1.0 ) );
	nodeVar36 = textureLoad( nodeUniform28, vec2<i32>( ( object.nodeUniform29 * vec3<f32>( vec2<f32>( vec2<i32>( clamp( floor( ( glassUvG * object.nodeUniform30 ) ), vec2<f32>( 0.0, 0.0 ), ( object.nodeUniform30 - vec2<f32>( 1.0 ) ) ) ) ), 1.0 ) ).xy ), u32( 0u ) );
	let nodeConst51 = length( v_positionView );

	if ( ( ( ( object.nodeUniform27 > 0.5 ) && ( nodeVar36.y > 0.0 ) ) && ( nodeVar36.y < ( nodeConst51 * 0.995 ) ) ) ) {

		nodeVar35 = glassScreenUVTrue;

	} else {

		nodeVar35 = glassUvG;

	}

	glassUvG = nodeVar35;
	nodeVar38 = textureLoad( nodeUniform28, vec2<i32>( ( object.nodeUniform29 * vec3<f32>( vec2<f32>( vec2<i32>( clamp( floor( ( glassUvR * object.nodeUniform30 ) ), vec2<f32>( 0.0, 0.0 ), ( object.nodeUniform30 - vec2<f32>( 1.0 ) ) ) ) ), 1.0 ) ).xy ), u32( 0u ) );

	if ( ( ( ( object.nodeUniform27 > 0.5 ) && ( nodeVar38.y > 0.0 ) ) && ( nodeVar38.y < ( nodeConst51 * 0.995 ) ) ) ) {

		nodeVar37 = glassScreenUVTrue;

	} else {

		nodeVar37 = glassUvR;

	}

	glassUvR = nodeVar37;
	nodeVar40 = textureLoad( nodeUniform28, vec2<i32>( ( object.nodeUniform29 * vec3<f32>( vec2<f32>( vec2<i32>( clamp( floor( ( glassUvB * object.nodeUniform30 ) ), vec2<f32>( 0.0, 0.0 ), ( object.nodeUniform30 - vec2<f32>( 1.0 ) ) ) ) ), 1.0 ) ).xy ), u32( 0u ) );

	if ( ( ( ( object.nodeUniform27 > 0.5 ) && ( nodeVar40.y > 0.0 ) ) && ( nodeVar40.y < ( nodeConst51 * 0.995 ) ) ) ) {

		nodeVar39 = glassScreenUVTrue;

	} else {

		nodeVar39 = glassUvB;

	}

	glassUvB = nodeVar39;
	glassAcc = vec3<f32>( 0.0, 0.0, 0.0 );
	glassAccA = 0.0;

	if ( ( object.nodeUniform52 > 0.0 ) ) {


		for ( var i : i32 = 0; i < 4; i ++ ) {


			if ( ( object.nodeUniform48 > 0.0 ) ) {

				let nodeConst52 = f32( i );
				let nodeConst53 = ( ( nodeConst52 * 2.399963229728653 ) + ( fn24( fragCoord.xy ) * 6.283185307179586 ) );
				let nodeConst54 = ( ( vec2<f32>( cos( nodeConst53 ), sin( nodeConst53 ) ) * vec2<f32>( ( sqrt( ( ( nodeConst52 + 0.5 ) / 4.0 ) ) * ( ( object.nodeUniform52 * object.nodeUniform54 ) * clamp( ( nodeConst50 * ( object.nodeUniform50.x / object.nodeUniform49.x ) ), 0.2, 1.0 ) ) ) ) ) / object.nodeUniform50 );
				nodeVar41 = textureSampleLevel( nodeUniform53, nodeUniform53_sampler, ( glassUvR + nodeConst54 ), glassLod );
				nodeVar42 = textureSampleLevel( nodeUniform53, nodeUniform53_sampler, ( glassUvG + nodeConst54 ), glassLod );
				nodeVar43 = textureSampleLevel( nodeUniform53, nodeUniform53_sampler, ( glassUvB + nodeConst54 ), glassLod );
				glassAcc = ( glassAcc + vec3<f32>( nodeVar41.x, nodeVar42.y, nodeVar43.z ) );
				glassAccA = ( glassAccA + ( ( ( nodeVar41.w + nodeVar42.w ) + nodeVar43.w ) / 3.0 ) );
				

			} else {

				let nodeConst52 = f32( i );
				let nodeConst53 = ( ( nodeConst52 * 2.399963229728653 ) + ( fn24( fragCoord.xy ) * 6.283185307179586 ) );
				let nodeConst54 = ( ( vec2<f32>( cos( nodeConst53 ), sin( nodeConst53 ) ) * vec2<f32>( ( sqrt( ( ( nodeConst52 + 0.5 ) / 4.0 ) ) * ( ( object.nodeUniform52 * object.nodeUniform54 ) * clamp( ( nodeConst50 * ( object.nodeUniform50.x / object.nodeUniform49.x ) ), 0.2, 1.0 ) ) ) ) ) / object.nodeUniform50 );
				nodeVar44 = textureSampleLevel( nodeUniform53, nodeUniform53_sampler, ( glassUvG + nodeConst54 ), glassLod );
				glassAcc = ( glassAcc + nodeVar44.xyz );
				glassAccA = ( glassAccA + nodeVar44.w );
				

			}


		}

		glassAcc = ( glassAcc / vec3<f32>( 4.0 ) );
		glassAccA = ( glassAccA / 4.0 );
		

	} else {


		if ( ( object.nodeUniform48 > 0.0 ) ) {

			nodeVar45 = textureSampleLevel( nodeUniform53, nodeUniform53_sampler, ( glassUvR + vec2<f32>( 0.0, 0.0 ) ), glassLod );
			nodeVar46 = textureSampleLevel( nodeUniform53, nodeUniform53_sampler, ( glassUvG + vec2<f32>( 0.0, 0.0 ) ), glassLod );
			nodeVar47 = textureSampleLevel( nodeUniform53, nodeUniform53_sampler, ( glassUvB + vec2<f32>( 0.0, 0.0 ) ), glassLod );
			glassAcc = ( glassAcc + vec3<f32>( nodeVar45.x, nodeVar46.y, nodeVar47.z ) );
			glassAccA = ( glassAccA + ( ( ( nodeVar45.w + nodeVar46.w ) + nodeVar47.w ) / 3.0 ) );
			

		} else {

			nodeVar48 = textureSampleLevel( nodeUniform53, nodeUniform53_sampler, ( glassUvG + vec2<f32>( 0.0, 0.0 ) ), glassLod );
			glassAcc = ( glassAcc + nodeVar48.xyz );
			glassAccA = ( glassAccA + nodeVar48.w );
			

		}

		

	}


	if ( ( object.nodeUniform55 > 0.5 ) ) {


		if ( ( object.nodeUniform58 >= 0.0 ) ) {

			nodeVar50 = object.nodeUniform58;

		} else {

			nodeVar50 = length( glassOffG );

		}

		nodeVar49 = exp( ( ( - ( ( - log( max( object.nodeUniform56, vec3<f32>( 0.0001, 0.0001, 0.0001 ) ) ) ) / vec3<f32>( max( object.nodeUniform57, 0.0001 ) ) ) ) * vec3<f32>( nodeVar50 ) ) );

	} else {

		nodeVar49 = vec3<f32>( 1.0, 1.0, 1.0 );

	}

	glassT = nodeVar49;

	if ( nodeConst12 ) {

		glassT = exp( ( - ( ( ( ( - log( max( object.nodeUniform59, vec3<f32>( 0.0001, 0.0001, 0.0001 ) ) ) ) / vec3<f32>( max( object.nodeUniform60, 0.0001 ) ) ) * vec3<f32>( glassLLiq ) ) + ( ( ( - log( max( object.nodeUniform61, vec3<f32>( 0.0001, 0.0001, 0.0001 ) ) ) ) / vec3<f32>( max( object.nodeUniform62, 0.0001 ) ) ) * vec3<f32>( glassLAir ) ) ) ) );
		

	}

	nodeVar51 = textureSample( nodeUniform63, nodeUniform63_sampler, vec2<f32>( Roughness, clamp( dot( normalWorld, glassV ), 0.0, 1.0 ) ) ).xy;
	glassFresnel = ( ( SpecularColorBlended * vec3<f32>( nodeVar51.x ) ) + vec3<f32>( ( SpecularF90 * nodeVar51.y ) ) );
	let nodeConst55 = ( DiffuseContribution * glassT );
	glassBackdrop = vec4<f32>( ( ( ( vec3<f32>( 1.0 ) - glassFresnel ) * nodeConst55 ) * glassAcc ), ( 1.0 - ( ( 1.0 - glassAccA ) * ( ( ( nodeConst55.x + nodeConst55.y ) + nodeConst55.z ) / 3.0 ) ) ) );

	if ( nodeConst12 ) {

		glassFoamA = ( 1.0 - exp( ( ( - object.nodeUniform64 ) * glassLFoam ) ) );
		glassBackdrop = vec4<f32>( ( ( glassBackdrop.xyz * vec3<f32>( ( 1.0 - glassFoamA ) ) ) + ( ( ( object.nodeUniform65 * vec3<f32>( ( dot( glassAcc, vec3<f32>( 0.2126, 0.7152, 0.0722 ) ) + object.nodeUniform66 ) ) ) * ( vec3<f32>( 1.0 ) - glassFresnel ) ) * vec3<f32>( glassFoamA ) ) ), ( 1.0 - ( ( 1.0 - glassBackdrop.w ) * ( 1.0 - glassFoamA ) ) ) );
		

	}

	glassScatter = vec3<f32>( 0.0, 0.0, 0.0 );

	if ( ( nodeConst12 && ( ( dot( ( object.nodeUniform67 + object.nodeUniform68 ), vec3<f32>( 1.0, 1.0, 1.0 ) ) > 0.0 ) && ( dot( object.nodeUniform69, vec3<f32>( 1.0, 1.0, 1.0 ) ) > 0.0 ) ) ) ) {

		glassSigT = ( ( ( - log( max( object.nodeUniform59, vec3<f32>( 0.0001, 0.0001, 0.0001 ) ) ) ) / vec3<f32>( max( object.nodeUniform60, 0.0001 ) ) ) + object.nodeUniform67 );

		if ( nodeConst4 ) {

			nodeVar52 = glassLiquidStart;

		} else {


			if ( ( glassDy1 > 0.0 ) ) {

				nodeVar53 = 0.0;

			} else {

				nodeVar53 = ( 1.0 - glassFLiq );

			}

			nodeVar52 = nodeVar53;

		}

		glassT0 = nodeVar52;
		glassLOut = length( glassOffG );
		glassDt = ( glassFLiq / 8.0 );
		glassCosT = glassV.y;
		glassG = object.nodeUniform70;
		glassPhase = ( ( 1.0 - ( glassG * glassG ) ) / pow( ( ( 1.0 + ( glassG * glassG ) ) - ( ( glassG * 2.0 ) * glassCosT ) ), 1.5 ) );
		glassDs = ( glassLOut * glassDt );

		for ( var i : i32 = 0; i < 8; i ++ ) {

			glassTk = ( glassT0 + ( glassDt * ( f32( i ) + glassIGN ) ) );
			glassYk = ( glassPW.y + ( glassOffG.y * glassTk ) );

			if ( nodeConst4 ) {

				let nodeConst56 = ( ( object.nodeUniform32 * vec4<f32>( v_positionWorld, 1.0 ) ).xyz - object.nodeUniform34 );
				let nodeConst57 = dot( nodeConst56, object.nodeUniform35 );
				let nodeConst58 = dot( nodeConst56, object.nodeUniform38 );
				nodeVar55 = ( dot( ( object.nodeUniform32 * vec4<f32>( v_positionWorld, 1.0 ) ).xyz, object.nodeUniform33 ) - ( ( ( sin( ( nodeConst57 * object.nodeUniform36.x ) ) * object.nodeUniform37.x ) + ( sin( ( nodeConst58 * object.nodeUniform36.y ) ) * object.nodeUniform37.y ) ) + ( sin( ( ( ( nodeConst57 + nodeConst58 ) * 0.7071067811865476 ) * object.nodeUniform36.z ) ) * object.nodeUniform37.z ) ) );

			} else {

				nodeVar55 = v_positionWorld.y;

			}


			if ( ( ( nodeVar55 + ( nodeVar6 * glassTk ) ) > ( object.nodeUniform42 - object.nodeUniform43 ) ) ) {

				nodeVar54 = object.nodeUniform68;

			} else {

				nodeVar54 = object.nodeUniform67;

			}

			glassScatter = ( glassScatter + ( ( ( ( exp( ( ( - glassSigT ) * vec3<f32>( ( glassLOut * ( glassTk - glassT0 ) ) ) ) ) * nodeVar54 ) * vec3<f32>( glassPhase ) ) * ( object.nodeUniform69 * exp( ( ( - glassSigT ) * vec3<f32>( max( ( glassYk - object.nodeUniform71 ), 0.0 ) ) ) ) ) ) * vec3<f32>( glassDs ) ) );

		}

		

	}

	glassBackdrop = vec4<f32>( ( glassBackdrop.xyz + ( glassScatter * ( vec3<f32>( 1.0 ) - glassFresnel ) ) ), glassBackdrop.w );

	if ( ( object.nodeUniform72 == 8.0 ) ) {

		glassBackdrop = vec4<f32>( glassScatter, 1.0 );
		

	}


	if ( ( object.nodeUniform72 == 1.0 ) ) {

		glassBackdrop = vec4<f32>( ( abs( ( glassUvG - glassScreenUVTrue ) ) * vec2<f32>( 50.0 ) ), 0.0, 1.0 );
		

	}


	if ( ( object.nodeUniform72 == 2.0 ) ) {

		glassBackdrop = vec4<f32>( vec3<f32>( ( glassLod / max( ( object.nodeUniform51 - 1.0 ), 1.0 ) ) ), 1.0 );
		

	}


	if ( ( object.nodeUniform72 == 3.0 ) ) {

		glassBackdrop = vec4<f32>( glassT, 1.0 );
		

	}


	if ( ( object.nodeUniform72 == 4.0 ) ) {

		glassBackdrop = vec4<f32>( glassAcc, 1.0 );
		

	}


	if ( ( object.nodeUniform72 == 5.0 ) ) {

		glassBackdrop = vec4<f32>( glassThickS, glassThickMeasured, 0.0, 1.0 );
		

	}


	if ( ( object.nodeUniform72 == 7.0 ) ) {

		glassBackdrop = vec4<f32>( glassFLiq, glassFFoam, 0.0, 1.0 );
		

	}

	DiffuseColor.w = ( DiffuseColor.w * mix( 1.0, glassBackdrop.w, Transmission ) );
	positionViewDirection = normalize( v_positionViewDirection );
	nodeVar56 = textureSample( nodeUniform63, nodeUniform63_sampler, vec2<f32>( Roughness, clamp( dot( normalView, positionViewDirection ), 0.0, 1.0 ) ) ).xy;
	let dfg = nodeVar56;
	let multiScatteringCompensation = ( ( SpecularColorBlended * vec3<f32>( ( ( 1.0 / ( dfg.x + dfg.y ) ) - 1.0 ) ) ) + vec3<f32>( 1.0 ) );
	singleScatteringDielectric = vec3<f32>( 0.0, 0.0, 0.0 );
	multiScatteringDielectric = vec3<f32>( 0.0, 0.0, 0.0 );
	let nodeConst59 = ( ( SpecularColor * vec3<f32>( dfg.x ) ) + vec3<f32>( ( SpecularF90 * dfg.y ) ) );
	singleScatteringDielectric = ( singleScatteringDielectric + nodeConst59 );
	let nodeConst60 = ( SpecularColor + ( ( vec3<f32>( 1.0 ) - SpecularColor ) * vec3<f32>( 0.047619 ) ) );
	let nodeConst61 = ( 1.0 - ( dfg.x + dfg.y ) );
	multiScatteringDielectric = ( multiScatteringDielectric + ( ( ( nodeConst59 * nodeConst60 ) / ( vec3<f32>( 1.0 ) - ( vec3<f32>( nodeConst61 ) * nodeConst60 ) ) ) * vec3<f32>( nodeConst61 ) ) );
	let nodeConst62 = normalize( ( render.cameraViewMatrix * vec4<f32>( ( render.nodeUniform73 - render.nodeUniform74 ), 0.0 ) ).xyz );
	nodeVar57 = ( vec3<f32>( clamp( dot( normalView, nodeConst62 ), 0.0, 1.0 ) ) * render.nodeUniform75 );
	directDiffuse = vec3<f32>( 0.0, 0.0, 0.0 );
	let nodeConst63 = clamp( dot( positionViewDirection, normalize( ( nodeConst62 + positionViewDirection ) ) ), 0.0, 1.0 );
	let nodeConst64 = exp2( ( ( ( nodeConst63 * -5.55473 ) - 6.98316 ) * nodeConst63 ) );
	directDiffuse = ( directDiffuse + ( ( nodeVar57 * ( DiffuseContribution * vec3<f32>( 0.3183098861837907 ) ) ) * ( vec3<f32>( 1.0 ) - ( ( SpecularColor * vec3<f32>( ( 1.0 - nodeConst64 ) ) ) + vec3<f32>( ( SpecularF90 * nodeConst64 ) ) ) ) ) );
	directSpecular = vec3<f32>( 0.0, 0.0, 0.0 );
	let nodeConst65 = normalize( ( nodeConst62 + positionViewDirection ) );
	let nodeConst66 = clamp( dot( positionViewDirection, nodeConst65 ), 0.0, 1.0 );
	let nodeConst67 = exp2( ( ( ( nodeConst66 * -5.55473 ) - 6.98316 ) * nodeConst66 ) );
	let nodeConst68 = max( Roughness, 0.045 );
	let nodeConst69 = ( nodeConst68 * nodeConst68 );
	directSpecular = ( directSpecular + ( ( nodeVar57 * ( ( ( ( SpecularColorBlended * vec3<f32>( ( 1.0 - nodeConst67 ) ) ) + vec3<f32>( ( SpecularF90 * nodeConst67 ) ) ) * vec3<f32>( fn110( nodeConst69, clamp( dot( normalView, nodeConst62 ), 0.0, 1.0 ), clamp( dot( normalView, positionViewDirection ), 0.0, 1.0 ) ) ) ) * vec3<f32>( fn112( nodeConst69, clamp( dot( normalView, nodeConst65 ), 0.0, 1.0 ) ) ) ) ) * multiScatteringCompensation ) );
	irradiance = vec3<f32>( 0.0, 0.0, 0.0 );
	irradiance = ( irradiance + render.nodeUniform76 );
	radiance = vec3<f32>( 0.0, 0.0, 0.0 );
	let nodeConst70 = normalize( ( render.cameraWorldMatrix * vec4<f32>( normalize( mix( reflect( ( - positionViewDirection ), normalView ), normalView, ( ( ( Roughness * Roughness ) * Roughness ) * Roughness ) ) ), 0.0 ) ).xyz );
	let nodeConst71 = ( object.nodeUniform78 * vec4<f32>( nodeConst70, 1.0 ) );
	let nodeConst72 = clamp( Roughness, 0.0, 1.0 );
	nodeVar58 = textureSampleLevel( nodeUniform77, nodeUniform77_sampler, vec3<f32>( ( - nodeConst71.x ), nodeConst71.yz ), ( ( object.nodeUniform80 * nodeConst72 ) * ( 2.0 - nodeConst72 ) ) );
	radiance = ( radiance + ( nodeVar58.xyz * vec3<f32>( object.nodeUniform81 ) ) );
	iblIrradiance = vec3<f32>( 0.0, 0.0, 0.0 );
	let nodeConst73 = ( object.nodeUniform78 * vec4<f32>( normalWorld, 1.0 ) );
	let nodeConst74 = clamp( 1.0, 0.0, 1.0 );
	nodeVar59 = textureSampleLevel( nodeUniform77, nodeUniform77_sampler, vec3<f32>( ( - nodeConst73.x ), nodeConst73.yz ), ( ( object.nodeUniform80 * nodeConst74 ) * ( 2.0 - nodeConst74 ) ) );
	iblIrradiance = ( iblIrradiance + ( ( nodeVar59.xyz * vec3<f32>( 3.141592653589793 ) ) * vec3<f32>( object.nodeUniform81 ) ) );
	nodeVar60 = ( ( irradiance * ( DiffuseContribution * vec3<f32>( 0.3183098861837907 ) ) ) * ( vec3<f32>( 1.0 ) - ( singleScatteringDielectric + multiScatteringDielectric ) ) );
	indirectDiffuse = vec3<f32>( 0.0, 0.0, 0.0 );
	indirectDiffuse = ( indirectDiffuse + nodeVar60 );
	singleScatteringMetallic = vec3<f32>( 0.0, 0.0, 0.0 );
	multiScatteringMetallic = vec3<f32>( 0.0, 0.0, 0.0 );
	let nodeConst75 = ( ( DiffuseColor.xyz * vec3<f32>( dfg.x ) ) + vec3<f32>( ( SpecularF90 * dfg.y ) ) );
	singleScatteringMetallic = ( singleScatteringMetallic + nodeConst75 );
	let nodeConst76 = ( DiffuseColor.xyz + ( ( vec3<f32>( 1.0 ) - DiffuseColor.xyz ) * vec3<f32>( 0.047619 ) ) );
	let nodeConst77 = ( 1.0 - ( dfg.x + dfg.y ) );
	multiScatteringMetallic = ( multiScatteringMetallic + ( ( ( nodeConst75 * nodeConst76 ) / ( vec3<f32>( 1.0 ) - ( vec3<f32>( nodeConst77 ) * nodeConst76 ) ) ) * vec3<f32>( nodeConst77 ) ) );
	let nodeConst78 = ( iblIrradiance * vec3<f32>( 0.3183098861837907 ) );
	nodeVar61 = ( ( radiance * mix( singleScatteringDielectric, singleScatteringMetallic, Metalness ) ) + ( mix( multiScatteringDielectric, multiScatteringMetallic, Metalness ) * nodeConst78 ) );
	nodeVar62 = ( ( DiffuseContribution * ( vec3<f32>( 1.0 ) - ( singleScatteringDielectric + multiScatteringDielectric ) ) ) * nodeConst78 );
	indirectSpecular = vec3<f32>( 0.0, 0.0, 0.0 );
	indirectSpecular = ( indirectSpecular + nodeVar61 );
	indirectDiffuse = ( indirectDiffuse + nodeVar62 );
	ambientOcclusion = 1.0;
	indirectDiffuse = ( indirectDiffuse * vec3<f32>( ambientOcclusion ) );
	indirectSpecular = ( indirectSpecular * vec3<f32>( clamp( ( ambientOcclusion - ( 1.0 - pow( ( clamp( dot( normalView, positionViewDirection ), 0.0, 1.0 ) + ambientOcclusion ), exp2( ( - ( 1.0 - ( Roughness * -16.0 ) ) ) ) ) ) ), 0.0, 1.0 ) ) );
	totalDiffuse = mix( vec4<f32>( ( directDiffuse + indirectDiffuse ), 1.0 ), glassBackdrop, Transmission ).xyz;
	totalSpecular = ( directSpecular + indirectSpecular );
	outgoingLight = ( totalDiffuse + totalSpecular );
	let nodeConst79 = max( vec4<f32>( ( outgoingLight + EmissiveColor ), DiffuseColor.w ), vec4<f32>( 0.0 ) );
	Output = nodeConst79;

	// result

	output.color = nodeConst79;

	return output;

}
